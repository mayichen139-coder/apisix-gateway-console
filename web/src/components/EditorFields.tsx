import { CopyOutlined, DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { App, AutoComplete, Button, Input, InputNumber, Modal, Select, Space, Switch, Tag } from 'antd';
import { createContext, useContext, useEffect, useId, useState } from 'react';
import type { ReactNode } from 'react';
import type { Json, JsonObject } from '../types';
import { array, copyText, errorText, object, pretty, str, strings } from '../utils/json';

export type SetField = (key: string, value: Json | undefined) => void;
export const ReadOnlyContext = createContext(false);
export const useReadOnly = () => useContext(ReadOnlyContext);
export function ReadOnlyProvider({ readOnly, children }: { readOnly: boolean; children: ReactNode }) {
  return <ReadOnlyContext.Provider value={readOnly}>
    <div className={readOnly ? 'workbench-readonly' : 'workbench-editing'}>{children}</div>
  </ReadOnlyContext.Provider>;
}

// Keep action slots in the grid so hiding write controls never shifts adjacent fields.
export function WriteActions({ children, empty }: { children: ReactNode; empty?: string }) {
  const readOnly = useReadOnly();
  return <div className="write-actions">
    {readOnly && empty && <span className="muted">{empty}</span>}
    <div inert={readOnly}>{children}</div>
  </div>;
}

export function CopyButton({ label, text }: { label: string; text: string }) {
  const { message } = App.useApp();
  return <Button type="text" icon={<CopyOutlined aria-hidden />} aria-label={label} title={label} onClick={async () => {
    try { await copyText(text); void message.success('已复制'); }
    catch (error) { void message.error(errorText(error)); }
  }} />;
}

export function Field({ path, label, children, hint, extra }: {
  path?: string; label: string; children: (id: string) => ReactNode; hint?: string; extra?: ReactNode;
}) {
  const id = useId();
  return <div className="field" data-field={path}>
    <div className="field-heading"><label htmlFor={id}>{label}</label>{extra}</div>
    {children(id)}{hint && <small className="muted">{hint}</small>}
  </div>;
}
interface FieldProps {
  path?: string; label: string; value?: Json; placeholder?: string; labelExtra?: ReactNode;
}
export function TextField({ path, label, value, onChange, multiline, placeholder, labelExtra }: FieldProps & {
  onChange: (value: string | undefined) => void; multiline?: boolean;
}) {
  const readOnly = useReadOnly();
  const props = { readOnly, value: str(value), placeholder: readOnly ? '—' : placeholder };
  return <Field path={path} label={label} extra={labelExtra}>{(id) => multiline ?
    <Input.TextArea id={id} {...props} onChange={(event) => onChange(event.target.value || undefined)} rows={3} /> :
    <Input id={id} {...props} onChange={(event) => onChange(event.target.value || undefined)} />}</Field>;
}
export function NumberField({ path, label, value, onChange, min, max, placeholder, labelExtra }: FieldProps & {
  onChange: (value: number | undefined) => void; min?: number; max?: number;
}) {
  const readOnly = useReadOnly();
  return <Field path={path} label={label} extra={labelExtra}>{(id) => <InputNumber id={id} readOnly={readOnly} controls={!readOnly}
    placeholder={placeholder ?? (readOnly ? '—' : undefined)} value={typeof value === 'number' ? value : null}
    min={min} max={max} onChange={(next) => onChange(next ?? undefined)} />}</Field>;
}
export function ChoiceField({ path, label, value, options, onChange, placeholder, required = false, labelExtra }: FieldProps & {
  options: (string | { label: string; value: string })[]; onChange: (value: string | undefined) => void; required?: boolean;
}) {
  const readOnly = useReadOnly();
  const choices = options.map((option) => typeof option === 'string' ? { label: option, value: option } : option);
  const selected = str(value) || undefined;
  if (selected && !choices.some((choice) => choice.value === selected)) choices.push({ label: selected + '（当前值）', value: selected });
  return <Field path={path} label={label} extra={labelExtra}>{(id) => <Select id={id} value={selected} onChange={onChange} options={choices}
    disabled={readOnly} allowClear={!readOnly && !required} placeholder={readOnly ? '—' : placeholder} showSearch optionFilterProp="label" />}</Field>;
}
export function TagsField({ path, label, value, options = [], onChange, labelExtra, placeholder }: FieldProps & {
  options?: string[]; onChange: (value: string[] | undefined) => void;
}) {
  const readOnly = useReadOnly();
  return <Field path={path} label={label} extra={labelExtra}>{(id) => <Select id={id} mode="tags" disabled={readOnly}
    value={strings(value)} options={options.map((entry) => ({ value: entry }))}
    onChange={(entries) => onChange(entries.length ? entries : undefined)} tokenSeparators={[',']}
    placeholder={placeholder ?? (readOnly ? '—' : '输入后按 Enter')} />}</Field>;
}
export function ToggleField({ label, value, onChange }: { label: string; value?: Json; onChange: (value: boolean) => void }) {
  const readOnly = useReadOnly();
  return <Field label={label}>{(id) => <Switch id={id} disabled={readOnly} checked={value === true} onChange={onChange} />}</Field>;
}
export function JsonField({ path, label, value, onChange, onInvalid }: {
  path?: string; label: string; value?: Json; onChange: (value: Json | undefined) => void; onInvalid?: (invalid: boolean) => void;
}) {
  const readOnly = useReadOnly();
  const formatted = value === undefined ? '' : pretty(value);
  const [text, setText] = useState(formatted);
  const [error, setError] = useState('');
  useEffect(() => {
    if (document.activeElement?.getAttribute('data-json-field') === label) return;
    setText(formatted);
    setError('');
  }, [formatted, label]);
  return <Field path={path} label={label}>{(id) => <>
    <Input.TextArea id={id} readOnly={readOnly} placeholder={readOnly ? '—' : undefined} data-json-field={label} className="mono" rows={4} value={text} status={error ? 'error' : undefined} spellCheck={false}
      onChange={(event) => {
        const next = event.target.value;
        setText(next);
        try {
          const parsed = next.trim() ? JSON.parse(next) as Json : undefined;
          setError(''); onInvalid?.(false); onChange(parsed);
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : 'JSON 语法错误'); onInvalid?.(true);
        }
      }} />
    {error && <small role="alert" className="text-error">{error}</small>}
  </>}</Field>;
}
export const methods = ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS', 'CONNECT', 'TRACE', 'PURGE'];
const methodTones: Record<string, string> = { GET: 'blue', POST: 'green', PUT: 'amber', PATCH: 'amber', DELETE: 'red' };
export const methodClass = (method: string) => 'method-pill mono ' + (methodTones[method.toUpperCase()] ?? 'slate');

export function MethodPicker({ value, onChange }: { value?: Json; onChange: (value?: string[]) => void }) {
  const readOnly = useReadOnly();
  const current = strings(value);
  const extended = [...new Set([...methods.slice(7), ...current.filter(method => !methods.includes(method))])];
  const [showMore, setShowMore] = useState(() => extended.some((method) => current.includes(method)));
  const moreId = useId();
  const buttons = (options: string[]) => options.map((method) => {
    const selected = current.includes(method);
    return <button type="button" disabled={readOnly} className={methodClass(method)} aria-pressed={selected} key={method} onClick={() => {
      const next = selected ? current.filter((item) => item !== method) : [...current, method];
      onChange(next.length ? next : undefined);
    }}>{method}</button>;
  });
  return <div className="field" role="group" aria-label="HTTP 方法" data-field="methods">
    <strong>HTTP 方法</strong>
    <Space wrap>
      <Button className="all-methods" disabled={readOnly} size="small" aria-pressed={!current.length} type={current.length ? 'default' : 'primary'} onClick={() => onChange()}>全部方法（不限）</Button>
      <div className="method-picker">{buttons(methods.slice(0, 7))}</div>
      <Button size="small" type="link" aria-expanded={showMore} aria-controls={moreId} onClick={() => setShowMore(!showMore)}>{showMore ? '收起扩展方法' : '更多方法'}</Button>
    </Space>
    <div id={moreId} hidden={!showMore}><div className="method-picker">{buttons(extended)}</div></div>
  </div>;
}

export const isPrefixUri = (uri: string) => uri.endsWith('*');

export function UriListField({ values, onChange }: { values: string[]; onChange: (values: string[]) => void }) {
  const readOnly = useReadOnly();
  const [batch, setBatch] = useState<string>();
  const pasted = [...new Set((batch ?? '').split(/[\r\n,]+/).map((value) => value.trim()).filter(Boolean))];
  const invalid = pasted.filter((value) => !value.startsWith('/'));
  const pathsId = useId();
  return <div className="field" role="group" aria-label="匹配 URI" data-field="uri">
    <div className="toolbar spread"><strong>匹配 URI</strong><span className="muted">{values.length} 条路径</span></div>
    <div className="uri-editor-list">{values.map((uri, index) => {
      const valid = uri.startsWith('/') && values.indexOf(uri) === index;
      const errorId = `${pathsId}-error-${index}`;
      return <div className="field" key={index}>
        <div className="uri-editor-row">
          <Tag color={isPrefixUri(uri) ? 'blue' : 'default'}>{isPrefixUri(uri) ? '前缀 *' : '精确'}</Tag>
          <Input className="mono" readOnly={readOnly} value={uri} aria-label={`URI ${index + 1}`} aria-invalid={!valid}
            aria-describedby={valid ? undefined : errorId} status={valid || !uri ? undefined : 'error'} placeholder="/api/orders/*"
            onChange={(event) => onChange(values.map((value, i) => i === index ? event.target.value.trim() : value))} />
          <CopyButton label={'复制 URI ' + uri} text={uri} />
          <WriteActions><Button danger type="text" icon={<DeleteOutlined aria-hidden="true" />} aria-label={`删除 URI ${index + 1}`}
            onClick={() => onChange(values.filter((_, i) => i !== index))} /></WriteActions>
        </div>
        {!valid && <small id={errorId} className="text-error">{uri.startsWith('/') ? '该路径已存在' : '请输入以 / 开头的路径'}</small>}
      </div>;
    })}</div>
    <WriteActions empty={!values.length ? '未配置' : undefined}><Space wrap>
      <Button size="small" icon={<PlusOutlined aria-hidden="true" />} onClick={() => onChange([...values, ''])}>添加路径</Button>
      <Button size="small" onClick={() => setBatch('')}>批量粘贴</Button>
    </Space></WriteActions>
    <Modal open={!readOnly && batch !== undefined} title="批量粘贴 URI" okText="添加路径" cancelText="取消"
      onCancel={() => setBatch(undefined)} okButtonProps={{ disabled: !pasted.length || Boolean(invalid.length) }}
      onOk={() => {
        const blanksRemoved = values.filter(Boolean);
        onChange([...new Set([...blanksRemoved, ...pasted])]);
        setBatch(undefined);
      }}>
      <div className="stack">
        <Input.TextArea aria-label="批量 URI" value={batch ?? ''} onChange={(event) => setBatch(event.target.value)}
          className="mono" rows={8} placeholder={'/api/orders\n/api/products/*'} />
        {invalid.length > 0 && <small role="alert" className="text-error">以下路径须以 / 开头：{invalid.join('、')}</small>}
      </div>
    </Modal>
  </div>;
}

export function KeyValueBuilder({ value, onChange, onInvalid }: {
  value?: Json; onChange: (labels?: JsonObject) => void; onInvalid: (invalid: boolean) => void;
}) {
  const readOnly = useReadOnly();
  const [entries, setEntries] = useState(() => Object.entries(object(value)));
  function update(next: typeof entries) {
    setEntries(next);
    const keys = next.map(([key]) => key.trim());
    const invalid = keys.some((key) => !key) || new Set(keys).size !== keys.length ||
      next.some(([, label]) => typeof label !== 'string' || !/^\S{1,256}$/.test(label));
    onInvalid(invalid);
    if (!invalid) onChange(next.length ? Object.fromEntries(next.map(([key, label]) => [key.trim(), label])) : undefined);
  }
  return <div className="field" role="group" aria-label="标签" data-field="labels">
    <strong>标签 labels</strong>
    {entries.map(([key, value], index) => <div className="key-value-row" key={index}>
      <Input readOnly={readOnly} aria-label={`标签键 ${index + 1}`} placeholder="标签键" value={key}
        status={!key.trim() || entries.some(([other], i) => i < index && other.trim() === key.trim()) ? 'error' : undefined}
        onChange={(event) => update(entries.map((entry, i) => i === index ? [event.target.value, value] : entry))} />
      <Input readOnly={readOnly} aria-label={`标签值 ${index + 1}`} placeholder="标签值（不含空白）" value={str(value)}
        status={typeof value === 'string' && /^\S{1,256}$/.test(value) ? undefined : 'error'}
        onChange={(event) => update(entries.map((entry, i) => i === index ? [key, event.target.value] : entry))} />
      <WriteActions><Button danger type="text" icon={<DeleteOutlined aria-hidden="true" />} aria-label={`删除标签 ${index + 1}`}
        onClick={() => update(entries.filter((_, i) => i !== index))} /></WriteActions>
    </div>)}
    <WriteActions empty={!entries.length ? '未配置' : undefined}><Button size="small" icon={<PlusOutlined aria-hidden="true" />} onClick={() => update([...entries, ['', '']])}>添加标签</Button></WriteActions>
  </div>;
}

const operatorLabels: Record<string, string> = {
  '==': '等于', '~=': '不等于', '~~': '正则', '~*': '忽略大小写正则', in: '属于列表', has: '包含', ipmatch: '匹配 IP 段',
  '>': '大于', '<': '小于', '>=': '大于或等于', '<=': '小于或等于',
};
const groupOps = ['AND', 'OR', '!AND', '!OR'];
const variableOptions = ['http_x_', 'arg_', 'cookie_', 'server_port', 'remote_addr', 'scheme', 'request_uri', 'host', 'http_user_agent']
  .map((value) => ({ value }));
const newCondition: Json[] = ['http_x_cohort', '==', 'beta'];

// The autocomplete normally owns its input. Keep the text selectable when locked.
function VariableInput(props: React.ComponentProps<typeof Input>) {
  const readOnly = useReadOnly();
  return <Input {...props} readOnly={readOnly || props.readOnly} />;
}

export function VarsBuilder({ value, onChange }: { value?: Json; onChange: (next?: Json[]) => void }) {
  const readOnly = useReadOnly();
  function rows(items: Json[], update: (next: Json[]) => void, depth: number): ReactNode {
    return <div className={'vars-list ' + (depth ? 'nested' : '')}>
      {items.map((entry, index) => {
        const row = array(entry);
        const group = groupOps.includes(str(row[0]));
        const known = row.length === 3 && typeof row[0] === 'string' && typeof row[1] === 'string' &&
          (row[2] === null || typeof row[2] !== 'object' || Array.isArray(row[2]));
        const replace = (value: Json) => update(items.map((other, i) => i === index ? value : other));
        const remove = <WriteActions><Button size="small" type="text" danger icon={<DeleteOutlined aria-hidden="true"  />} aria-label="移除条件" onClick={() => update(items.filter((_, i) => i !== index))} /></WriteActions>;
        return <div key={index} className="vars-entry">{group && depth < 6 ? <>
          <div className="toolbar"><Select disabled={readOnly} size="small" aria-label="条件分组" value={str(row[0])}
            options={groupOps.map((op) => ({ value: op }))} onChange={(op) => replace([op, ...row.slice(1)])} />{remove}</div>
          {rows(row.slice(1), (next) => replace([row[0], ...next]), depth + 1)}
        </> : <div className="vars-row">
          {known ? <>
            <AutoComplete open={readOnly ? false : undefined} aria-label="变量名" value={str(row[0])} placeholder="如 http_x_cohort" options={variableOptions}
              filterOption={(input, option) => Boolean(option?.value.startsWith(input.toLowerCase()))}
              onChange={readOnly ? undefined : (name) => replace([name, row[1], row[2]])}><VariableInput /></AutoComplete>
            <Select disabled={readOnly} aria-label="运算符" value={str(row[1])} options={[...new Set([...Object.keys(operatorLabels), str(row[1])])]
              .map((op) => ({ value: op, label: [op, operatorLabels[op]].filter(Boolean).join(' ') }))}
              onChange={(op) => replace([row[0], op, op === 'in' && !Array.isArray(row[2]) ? [row[2]] : row[2]])} />
            <Input readOnly={readOnly} aria-label="匹配值" placeholder={Array.isArray(row[2]) ? '使用逗号分隔' : '输入比较值'}
              value={Array.isArray(row[2]) ? row[2].join(',') : String(row[2])} onChange={(event) => {
              const next = event.target.value;
              replace([row[0], row[1], Array.isArray(row[2]) ? next.split(',') :
                typeof row[2] === 'number' && next.trim() && Number.isFinite(Number(next)) ? Number(next)
                : typeof row[2] === 'boolean' && ['true', 'false'].includes(next) ? next === 'true' : next]);
            }} />
          </> : <code className="muted">{JSON.stringify(entry)} · 在 JSON 模式编辑</code>}
          {remove}</div>}</div>;
      })}
      <WriteActions empty={!items.length ? '未配置' : undefined}><Space wrap><Button size="small" icon={<PlusOutlined aria-hidden="true"  />} onClick={() => update([...items, newCondition])}>添加条件</Button>
        {depth < 6 && <Button size="small" icon={<PlusOutlined aria-hidden="true"  />} onClick={() => update([...items, ['OR', newCondition]])}>添加 OR 分组</Button>}</Space></WriteActions>
    </div>;
  }
  return <div className="field" data-field="vars"><strong>高级匹配条件 vars</strong>
    {array(value).length > 0 && <div aria-hidden="true" className="vars-row vars-header"><span>变量名</span><span>运算符</span><span>匹配值</span></div>}
    {rows(array(value), (next) => onChange(next.length ? next : undefined), 0)}</div>;
}

export function pluginField(field: string, label: string, doc: JsonObject, set: SetField, kind: 'text' | 'number' | 'tags' | 'boolean' = 'text') {
  const props = { path: field, label, value: doc[field], onChange: (value: Json | undefined) => set(field, value) };
  if (kind === 'number') return <NumberField key={field} {...props} />;
  if (kind === 'tags') return <TagsField key={field} {...props} />;
  if (kind === 'boolean') return <ToggleField key={field} {...props} />;
  return <TextField key={field} {...props} />;
}
