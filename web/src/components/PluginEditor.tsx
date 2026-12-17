import { Alert, Button, Input, InputNumber, Progress, Segmented, Slider, Space, Tag } from 'antd';
import { useEffect, useState } from 'react';
import { usePluginDetail } from '../api';
import { useConsole } from '../context';
import type { Json, JsonObject, Plugin } from '../types';
import { array, change, errorText, num, object, parseObject, pretty, str, strings } from '../utils/json';
import { runRegex } from '../utils/regex';
import { Field, JsonField, NumberField, pluginField, TextField, ToggleField, useReadOnly, VarsBuilder, WriteActions } from './EditorFields';
import type { SetField } from './EditorFields';
import { JsonEditor } from './JsonEditor';

interface Props {
  name: string; config: JsonObject; schema?: Plugin['schema'];
  onChange: (config: JsonObject) => void; onInvalid: (invalid: boolean) => void;
}
const supported = ['forward-auth', 'proxy-rewrite', 'traffic-split', 'limit-count', 'cors', 'real-ip'];
export function PluginEditor({ name, config: doc, schema, onChange, onInvalid }: Props) {
  const { envId } = useConsole();
  const [text, setText] = useState(() => pretty(doc));
  const [mode, setMode] = useState(supported.includes(name) ? '表单' : 'JSON');
  const detail = usePluginDetail(envId, name, undefined, !schema && mode === 'JSON');
  const resolvedSchema = schema ?? detail.data?.items?.[0]?.schema;
  const [error, setError] = useState('');
  const [invalidFields, setInvalidFields] = useState<string[]>([]);
  function invalid(field: string, status: boolean) {
    const next = invalidFields.filter(item => item !== field);
    if (status) next.push(field);
    setInvalidFields(next);
    onInvalid(next.length > 0);
  }
  const set: SetField = (key, value) => onChange(change(doc, key, value));
  function updateJson(value: string) {
    setText(value);
    try { onChange(parseObject(value)); setError(''); onInvalid(false); }
    catch (cause) { setError(errorText(cause)); onInvalid(true); }
  }
  function toggle(next: string) {
    if (next === 'JSON') setText(pretty(doc));
    setMode(next);
  }
  const f = (key: string, label: string, kind?: 'text' | 'number' | 'boolean' | 'tags') => pluginField(key, label, doc, set, kind);
  const jsonField = (key: string, label: string) => <JsonField key={key} label={label} value={doc[key]}
    onInvalid={(status) => invalid(key, status)} onChange={(value) => set(key, value)} />;
  const forms: Record<string, () => React.ReactNode> = {
    'forward-auth': () => <>
      {f('uri', '鉴权 URI')}{f('request_method', '鉴权请求方法')}{f('request_headers', '发送给鉴权服务的请求头', 'tags')}
      {f('upstream_headers', '传递给业务上游的响应头', 'tags')}{f('client_headers', '返回给客户端的响应头', 'tags')}
      <div className="columns two">{f('timeout', '超时（毫秒）', 'number')}{f('ssl_verify', '校验 TLS 证书', 'boolean')}</div>
    </>,
    'proxy-rewrite': () => <><div className="columns two">{f('uri', '固定改写 URI')}{f('host', '改写 Host')}</div>
      {f('method', '改写请求方法')}<RewriteFields doc={doc} set={set} />{jsonField('headers', '请求头变换 headers（JSON）')}</>,
    'traffic-split': () => <TrafficSplit rules={doc.rules} setRules={(rules) => set('rules', rules)} />,
    'limit-count': () => <div className="columns two">{f('count', '窗口请求数', 'number')}{f('time_window', '窗口长度（秒）', 'number')}
      {f('key', '计数键')}{f('key_type', '键类型')}{f('policy', '计数策略')}{f('rejected_code', '拒绝状态码', 'number')}{f('rejected_msg', '拒绝消息')}</div>,
    cors: () => <div className="columns two">{f('allow_origins', '允许的来源')}{f('allow_methods', '允许的方法')}{f('allow_headers', '允许的请求头')}
      {f('expose_headers', '对客户端公开的响应头')}{f('max_age', '预检缓存（秒）', 'number')}{f('allow_credential', '允许凭证', 'boolean')}</div>,
    'real-ip': () => <>{f('source', '客户端 IP 来源变量')}{f('trusted_addresses', '可信代理地址 / CIDR', 'tags')}{f('recursive', '递归解析', 'boolean')}</>,
  };
  return <div className="stack">
      {supported.includes(name) && <Segmented options={['表单', 'JSON']} value={mode} onChange={toggle} disabled={Boolean(error || invalidFields.length)} />}
      {error && <Alert showIcon type="error" message={error} />}
      {mode === 'JSON' ? <JsonEditor value={text} onChange={updateJson} schema={resolvedSchema} label={name + ' JSON 配置'} /> :
        <div className="stack">{forms[name]?.()}
          <ToggleField label="停用此插件（_meta.disable）" value={object(doc._meta).disable}
            onChange={(value) => set('_meta', { ...object(doc._meta), disable: value })} />
          <NumberField label="覆盖执行优先级（_meta.priority）" value={object(doc._meta).priority}
            onChange={(value) => set('_meta', change(object(doc._meta), 'priority', value))} />
        </div>}
    </div>;
}
function RewriteFields({ doc, set }: { doc: JsonObject; set: SetField }) {
  const [sample, setSample] = useState('/api/v1/orders');
  const entries = array(doc.regex_uri);
  const [test, setTest] = useState<{ matched: boolean; output: string; error?: string }>();
  const [pattern, replacement] = strings(entries);
  useEffect(() => {
    if (!pattern) { setTest(undefined); return; }
    let active = true;
    const timer = setTimeout(() => {
      void runRegex(pattern, sample, replacement ?? '').then((result) => { if (active) setTest(result); });
    }, 150);
    return () => { active = false; clearTimeout(timer); };
  }, [pattern, replacement, sample]);
  const update = (index: number, value?: string) => {
    const next = [...entries];
    next[index] = value ?? '';
    if (next[0] === undefined) next[0] = '';
    if (next[1] === undefined) next[1] = '';
    set('regex_uri', next.some(Boolean) ? next : undefined);
  };
  return <div className="stack inset">
    <div className="columns two"><TextField label="正则表达式" value={pattern} onChange={(value) => update(0, value)} />
      <TextField label="替换表达式（如 /v2/$1）" value={replacement} onChange={(value) => update(1, value)} /></div>
    <Field label="本地正则沙盒 · 输入样例 URI">{(id) => <Input id={id} value={sample} onChange={(event) => setSample(event.target.value)} />}</Field>
    {test && <Alert type={test.error ? 'error' : test.matched ? 'success' : 'info'} showIcon
      message={test.error ?? (test.matched ? <code>{test.output}</code> : '样例 URI 未匹配')} />}
    {entries.length > 2 && <Tag>其余正则对可在 JSON 模式编辑</Tag>}
  </div>;
}
function TrafficSplit({ rules, setRules }: { rules?: Json; setRules: (rules: Json[]) => void }) {
  const readOnly = useReadOnly();
  const entries = array(rules);
  const [percentage, setPercentage] = useState(false);
  function replace(index: number, value: JsonObject) { setRules(entries.map((rule, at) => at === index ? value : rule)); }
  return <div className="stack">
    <div className="toolbar spread"><Segmented options={['相对权重', '百分比']} value={percentage ? '百分比' : '相对权重'}
      onChange={(value) => setPercentage(value === '百分比')} /></div>
    {entries.map((rule, index) => {
      const doc = object(rule);
      const targets = array(doc.weighted_upstreams);
      const total = targets.reduce<number>((sum, target) => sum + num(object(target).weight, 1), 0);
      const setTargets = (next: Json[]) => replace(index, { ...doc, weighted_upstreams: next });
      return <div className="stack inset" key={index}>
        <div className="toolbar spread"><strong>分流规则 {index + 1}</strong><WriteActions><Space>
          <Button size="small" disabled={index === 0} onClick={() => {
            const next = [...entries]; [next[index - 1], next[index]] = [next[index], next[index - 1]]; setRules(next);
          }}>上移</Button>
          <Button danger size="small" onClick={() => setRules(entries.filter((_, at) => at !== index))}>移除规则</Button></Space></WriteActions></div>
        {array(doc.match).map((match, at) => <VarsBuilder key={at} value={object(match).vars} onChange={(vars) =>
          replace(index, { ...doc, match: array(doc.match).map((entry, i) => i === at ? change(object(entry), 'vars', vars) : entry) })} />)}
        {!array(doc.match).length && <WriteActions><Button size="small" onClick={() => replace(index, { ...doc, match: [{ vars: [['http_x_cohort', '==', 'beta']] }] })}>添加匹配条件</Button></WriteActions>}
        {targets.map((target, at) => {
          const config = object(target);
          const weight = num(config.weight, 1);
          const percent = total ? Math.round(weight / total * 100) : 0;
          const update = (key: string, value?: Json) => setTargets(targets.map((entry, i) => i === at ? change(config, key, value) : entry));
          const updateWeight = (next: number) => {
            if (!percentage) { update('weight', next); return; }
            const weightLeft = targets.length > 1 ? 100 - next : 0;
            const otherTotal = total - weight;
            const share = targets.map((entry, i) => i === at ? 0 : otherTotal
              ? num(object(entry).weight, 1) / otherTotal * weightLeft
              : weightLeft / Math.max(1, targets.length - 1));
            const otherWeights = share.map(Math.floor);
            const remaining = weightLeft - otherWeights.reduce((sum, value) => sum + value, 0);
            const byRemainder = share.map((value, i) => ({ i, remainder: value - otherWeights[i] }))
              .filter(({ i }) => i !== at).sort((a, b) => b.remainder - a.remainder);
            for (const { i } of byRemainder.slice(0, remaining)) otherWeights[i]++;
            setTargets(targets.map((entry, i) => ({ ...object(entry),
              weight: i === at ? (targets.length === 1 ? 100 : next) : otherWeights[i],
            })));
          };
          return <div className="stack" key={at}><div className="toolbar">
            <Input readOnly={readOnly} className="grow" aria-label="目标 Upstream ID" value={str(config.upstream_id)} placeholder={config.upstream ? '内联目标（JSON）' : '常规上游（默认）'}
              onChange={(event) => update('upstream_id', event.target.value || undefined)} />
            <InputNumber readOnly={readOnly} controls={!readOnly} aria-label={percentage ? '分流百分比' : '分流权重'} value={percentage ? percent : weight}
              min={0} max={percentage ? 100 : undefined} precision={0} disabled={percentage && targets.length === 1}
              onChange={(value) => { if (value !== null) updateWeight(value); }} />
            <WriteActions><Button danger size="small" onClick={() => setTargets(targets.filter((_, i) => i !== at))}>移除</Button></WriteActions></div>
            <Slider aria-label={percentage ? '分流百分比滑块' : '分流权重滑块'} min={0} max={percentage ? 100 : Math.max(total, 100)}
              disabled={readOnly || percentage && targets.length === 1} value={percentage ? percent : weight} onChange={updateWeight} />
            <Progress percent={percent} size="small" />
          </div>;
        })}
        <WriteActions><Button size="small" onClick={() => setTargets([...targets, { weight: 1 }])}>添加目标</Button></WriteActions>
        {!total && targets.length > 0 && <Alert type="warning" showIcon message="至少一个分流目标需要正权重。" />}
      </div>;
    })}
    <WriteActions><Button onClick={() => setRules([...entries, { weighted_upstreams: [{ weight: 100 }] }])}>添加分流规则</Button></WriteActions>
  </div>;
}
