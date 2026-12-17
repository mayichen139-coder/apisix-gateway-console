import { Segmented } from 'antd';
import { useState } from 'react';
import type { ReactNode } from 'react';
import type { JsonObject } from '../types';
import { change, object, str } from '../utils/json';
import { discovery, upstreamIssues } from '../utils/upstream';
import { ChoiceField, JsonField, NumberField, TextField, useReadOnly } from './EditorFields';
import { NodeWeights } from './NodeWeights';
import type { SectionProps } from './ResourceWorkbench';

const advanced = ['hash_on', 'key', 'pass_host', 'upstream_host', 'retries', 'timeout', 'keepalive_pool', 'tls'];
const discoveryKeys = ['service_name', 'discovery_type', 'discovery_args'];

export function UpstreamSections({ draft, panel }: SectionProps) {
  const { doc, set } = draft;
  const [previous, setPrevious] = useState<JsonObject>({});
  const dynamic = discovery(doc);
  const readOnly = useReadOnly();
  const checks = object(doc.checks);
  const errors = [...draft.invalidFields, ...upstreamIssues(doc).map(e => e.path)];
  function switchMode(mode: string) {
    const next = mode === '服务发现';
    if (next === dynamic) return;
    setPrevious(doc);
    set('nodes', next ? undefined : previous.nodes ?? []);
    for (const k of discoveryKeys) set(k, next ? previous[k] ?? (k === 'discovery_type' ? '' : undefined) : undefined);
  }
  function text(key: string, label: string) {
    return <TextField path={key} label={label} value={doc[key]} onChange={v => set(key, v ?? (key === 'discovery_type' ? '' : undefined))} />;
  }
  function choice(key: string, label: string, options: string[]) {
    return <ChoiceField path={key} label={label} options={options} value={doc[key]} onChange={v => set(key, v)} />;
  }
  function json(key: string, label: string) {
    return <JsonField path={key} label={label} value={doc[key]} onChange={v => set(key, v)} onInvalid={v => draft.markInvalid(key, v)} />;
  }
  function fold(key: string, title: string, fields: string[], source: JsonObject, body: ReactNode) {
    const keys = fields.filter(k => source[k] !== undefined && source[k] !== null && source[k] !== '');
    const invalid = key === 'checks' ? (doc.checks !== undefined && checks !== doc.checks) ||
      errors.some(path => path.startsWith('checks')) : errors.some(path => fields.includes(path));
    return <details className="advanced-fields panel-fold" open={invalid || undefined}>
      <summary>{title} <span className="muted">{keys.map(k => typeof source[k] === 'object' ? k : k + ' ' + str(source[k])).join(' · ')}</span></summary>
      {body}
    </details>;
  }
  return <>
    {panel('节点与负载均衡', <div className="stack">
      <div className="columns two">
        {choice('type', '负载均衡算法 type', ['roundrobin', 'chash', 'ewma', 'least_conn'])}
        {choice('scheme', '协议 scheme', ['http', 'https', 'grpc', 'grpcs', 'tcp', 'tls', 'udp', 'kafka'])}
      </div>
      <Segmented aria-label="节点模式" className="upstream-mode" options={['静态节点', '服务发现']} value={dynamic ? '服务发现' : '静态节点'}
        disabled={readOnly || draft.invalidFields.some(k => discoveryKeys.includes(k) || k.startsWith('nodes'))} onChange={switchMode} />
      {dynamic ? <div className="columns two">
        {text('service_name', '发现服务名 service_name')}{text('discovery_type', '发现类型 discovery_type')}
        {json('discovery_args', '发现参数 discovery_args')}
      </div> : <NodeWeights value={doc.nodes} onChange={value => set('nodes', value)} />}
    </div>)}
    {fold('checks', '健康检查', ['active', 'passive'], checks, <div className="columns two">
      {['active', 'passive'].map(key => <JsonField key={key} path={'checks.' + key} label={key === 'active' ? '主动检查 checks.active' : '被动检查 checks.passive'}
        value={checks[key]} onInvalid={v => draft.markInvalid('checks.' + key, v)} onChange={v => {
          const next = change(checks, key, v);
          set('checks', Object.keys(next).length ? next : undefined);
        }} />)}
    </div>)}
    {fold('advanced', '高级负载均衡', advanced, doc, <div className="columns two">
      {(doc.type === 'chash' || doc.hash_on != null || doc.key != null) && <>{choice('hash_on', '哈希源 hash_on', ['vars', 'header', 'cookie', 'consumer', 'vars_combinations'])}
        {text('key', '哈希键 key')}</>}
      {choice('pass_host', '上游 Host 策略', ['pass', 'node', 'rewrite'])}
      {(doc.pass_host === 'rewrite' || doc.upstream_host != null) && text('upstream_host', '改写 Host')}
      <NumberField path="retries" label="重试次数" value={doc.retries} min={0} onChange={v => set('retries', v)} />
      {json('timeout', '超时 timeout（秒）')}{json('keepalive_pool', '连接池 keepalive_pool')}{json('tls', 'TLS')}
    </div>)}
  </>;
}
