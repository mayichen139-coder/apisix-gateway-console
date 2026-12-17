import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { Alert, Button, Input, Space, Tag } from 'antd';
import { useState } from 'react';
import type { Json } from '../types';
import { array, change, object } from '../utils/json';
import { nodesOf, weightPercentages } from '../utils/upstream';
import { Field, NumberField, TextField, useReadOnly, WriteActions } from './EditorFields';

export function NodeWeights({ value, onChange }: { value?: Json; onChange: (value?: Json) => void }) {
  const readOnly = useReadOnly();
  const [addressError, setAddressError] = useState('');
  const map = value !== undefined && value !== null && !Array.isArray(value) && typeof value === 'object';
  const list = weightPercentages(nodesOf(value));
  const source = map ? object(value) : undefined;
  const original = array(value);
  function editNode(index: number, field: string, next?: Json) {
    onChange(original.map((entry, at) => at === index ? change(object(entry), field, next) : entry));
  }
  function append() {
    if (!map) { onChange([...original, { host: '', port: 80, weight: 1 }]); return; }
    let key = '127.0.0.1:80';
    let port = 81;
    while (source && Object.hasOwn(source, key)) key = '127.0.0.1:' + port++;
    onChange({ ...source, [key]: 1 });
  }
  return <div className="stack" data-field="nodes">
    <div className="toolbar spread"><Space wrap><Tag>{map ? '地址映射对象' : '节点对象数组'}</Tag><small className="muted">{list.length} 个节点</small></Space>
      {map && <WriteActions><Button size="small" onClick={() => onChange(list.map((node) => ({ host: node.host.replace(/^\[|\]$/g, ''), port: node.port, weight: node.weight })))}>转换为节点数组</Button></WriteActions>}</div>
    {addressError && <Alert showIcon type="error" message={addressError} />}
    {list.map((node, index) => <div key={node.key} className={'node-row ' + (map ? 'node-map-row' : '')}>
      {map ? <Field path={'nodes.' + index + '.host'} label="节点地址">{(id) => <Input readOnly={readOnly} id={id} key={node.key} defaultValue={node.key} onBlur={(event) => {
        if (readOnly) return;
        const next = event.target.value.trim();
        if (!next || next === node.key) { event.target.value = node.key; return; }
        if (source && Object.hasOwn(source, next)) { setAddressError('节点地址已存在'); event.target.value = node.key; return; }
        setAddressError('');
        onChange(Object.fromEntries(Object.entries(source ?? {}).map(([key, weight]) => [key === node.key ? next : key, weight])));
      }} onPressEnter={(event) => event.currentTarget.blur()} />}</Field> :
        <><TextField path={'nodes.' + index + '.host'} label="主机"  value={node.host} onChange={(host) => editNode(index, 'host', host)} />
          <NumberField path={'nodes.' + index + '.port'} label="端口"  value={node.port} min={1} max={65535} onChange={(port) => editNode(index, 'port', port)} /></>}
      <NumberField path={'nodes.' + index + '.weight'} label="权重" min={0} value={node.weight}
        onChange={v => map ? onChange({ ...source, [node.key]: v ?? 0 }) : editNode(index, 'weight', v)} />
      <div className="field node-percent" title="同优先级权重占比"><span>占比</span><strong>{node.percent}%</strong></div>
      {!map && <NumberField path={'nodes.' + index + '.priority'} label="优先级" placeholder="默认 0" value={node.data.priority} onChange={(priority) => editNode(index, 'priority', priority)} />}
      <WriteActions><Button type="text" danger icon={<DeleteOutlined aria-hidden="true"  />} aria-label="移除节点" onClick={() =>
        onChange(map ? change(source ?? {}, node.key, undefined) : original.filter((_, at) => at !== index))} /></WriteActions>
    </div>)}
    <WriteActions empty={!list.length ? '暂无节点' : undefined}><Button size="small" icon={<PlusOutlined aria-hidden="true"  />} onClick={append}>添加节点</Button></WriteActions>
  </div>;
}
