import { Alert, App, Button, Drawer, Space } from 'antd';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useConsole, useDirty } from '../context';
import type { JsonObject, NativeType, ResourceItem } from '../types';
import { resourceNames } from '../types';
import { errorText, label, parseObject, pretty, str } from '../utils/json';
import type { ResourceChange } from './MutationConfirmModal';
import { Busy, Drift, EnvironmentBadge, RequestError } from './Common';
import { TextField } from './EditorFields';
import { JsonEditor } from './JsonEditor';
import { useResourceSchema } from './PluginOrchestration';

export function ResourceJsonDrawer({ open, type, item, loading, error, username, onClose, onRequest }: {
  open: boolean; type: NativeType | 'credentials'; item?: ResourceItem; loading?: boolean; error?: unknown; username?: string;
  onClose: () => void; onRequest: (change: ResourceChange) => void;
}) {
  const { modal } = App.useApp();
  const dirty = useRef(false);
  function close() {
    if (!dirty.current) { onClose(); return; }
    modal.confirm({ title: '关闭配置草稿？', okText: '关闭', cancelText: '继续编辑', autoFocusButton: 'cancel', onOk: onClose });
  }
  return <Drawer open={open} title={<DrawerTitle type={type} item={item} />} width={700} onClose={close}
    maskClosable={false} destroyOnHidden>
    {loading ? <Busy /> : error ? <RequestError error={error} /> : open && <ResourceJsonForm key={item?.id ?? 'new'} type={type}
      item={item} username={username} dirtyRef={dirty} onClose={close} onRequest={onRequest} />}
  </Drawer>;
}
function DrawerTitle({ type, item }: { type: NativeType | 'credentials'; item?: ResourceItem }) {
  const { env } = useConsole();
  return <Space wrap>{item ? '编辑 ' + label(item) : '新建 · ' + resourceNames[type]}<EnvironmentBadge env={env} /></Space>;
}
const starter: Partial<Record<NativeType | 'credentials', JsonObject>> = {
  stream_routes: { server_port: 9100 }, consumers: { username: '' }, credentials: { plugins: {} },
  consumer_groups: { plugins: {} }, plugin_configs: { plugins: {} }, plugin_metadata: {},
  services: { name: '', plugins: {} }, global_rules: { plugins: {} }, protos: { content: '' },
  ssls: { snis: [], cert: '', key: '' }, secrets: {},
};
function ResourceJsonForm({ type, item: live, username, dirtyRef, onClose, onRequest }: {
  dirtyRef: React.RefObject<boolean>;
  type: NativeType | 'credentials'; item?: ResourceItem; username?: string; onClose: () => void; onRequest: (change: ResourceChange) => void;
}) {
  const [item] = useState(live);
  const { canWrite } = useConsole();
  const schema = useResourceSchema(type);
  const [id, setId] = useState(item?.id ?? '');
  const [text, setText] = useState(() => pretty(item?.value ?? starter[type] ?? {}));
  const [error, setError] = useState('');
  const current = pretty(item?.value ?? starter[type] ?? {});
  const dirty = text !== current || id !== (item?.id ?? '');
  useEffect(() => {
    dirtyRef.current = dirty;
    return () => { dirtyRef.current = false; };
  }, [dirty, dirtyRef]);
  useDirty(dirty);
  const parsed = useMemo(() => { try { return parseObject(text); } catch { return undefined; } }, [text]);
  function submit() {
    try {
      if (!canWrite) return;
      const value = parseObject(text);
      const key = type === 'consumers' ? 'username' : 'id';
      const target = id.trim() || str(value[key]).trim();
      if (!target) throw new Error(type === 'consumers' ? '请输入消费者用户名' : '请输入资源 ID');
      if (value[key] !== undefined && value[key] !== '' && str(value[key]) !== target) throw new Error(`JSON 中的 ${key} 必须与目标 ID 相同`);
      if (type === 'credentials' && !username) throw new Error('缺少父消费者用户名');
      if (type === 'consumers') value.username = target;
      setError('');
      onRequest({ type, id: target, value, method: 'PUT', hash: item?.hash, create: !item, username });
    } catch (cause) { setError(errorText(cause)); }
  }
  return <div className="stack">
    <Drift visible={item?.external_drift} />
    {type === 'credentials' && <Alert type="info" showIcon message={`Consumer · ${username}`} />}
    {!item && <TextField label={type === 'consumers' ? '消费者用户名' : type === 'secrets' ? '资源 ID（例如 vault/my-secret）' : '资源 ID'}
      value={id} onChange={(value) => setId(value ?? '')} placeholder={str(parsed?.[type === 'consumers' ? 'username' : 'id'])} />}
    <JsonEditor value={text} label={resourceNames[type] + ' JSON 配置'} schema={schema.data} onChange={canWrite ? setText : undefined} />
    {error && <Alert type="error" showIcon message={error} />}
    <div className="toolbar spread"><span className="muted">{dirty ? '有未保存的草稿' : '配置 JSON'}{parsed ? '' : ' · 语法错误'}</span>
      <Space><Button onClick={onClose}>取消</Button><Button type="primary" onClick={submit} disabled={!canWrite || !parsed}>
        {type === 'credentials' ? '预览并保存凭证' : 'Dry-Run 校验并保存'}</Button></Space></div>
  </div>;
}
