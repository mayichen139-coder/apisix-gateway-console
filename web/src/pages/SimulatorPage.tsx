import { ExperimentOutlined } from '@ant-design/icons';
import { Alert, Button, Drawer, Input, Select, Space, Table, Tag } from 'antd';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { resourceReadPath, useApi } from '../api';
import { Busy, PageHeader, Panel, PluginChain, RequestError, ResourceLink, SourceBadge, UpstreamLink } from '../components/Common';
import { Field, methods } from '../components/EditorFields';
import { useConsole, useRouteContext } from '../context';
import { resolveRouteInheritance } from '../utils/inheritance';
import { errorText, label, listOrSingle, strings } from '../utils/json';
import type { ResourceItem, ResourceList } from '../types';
import { compareSimulation, simulate, simulationRows } from '../utils/routeMatch';
import type { MatchRequest } from '../utils/routeMatch';

const defaults: MatchRequest = { host: '', uri: '/', method: 'GET', ip: '127.0.0.1', port: '9080', headers: '', query: '', cookies: '' };
export function SimulatorPage() {
  const { envId } = useConsole();
  const [params] = useSearchParams();
  const fromId = params.get('route');
  return <Simulator key={JSON.stringify([envId, fromId])} envId={envId} fromId={fromId} />;
}

export function SimulationDrawer({ item, compare, onClose }: { compare?: boolean; item: ResourceItem; onClose: () => void }) {
  const { envId } = useConsole();
  return <Drawer open width={compare ? 820 : 640} title="本地静态模拟" onClose={onClose}>
    <Simulator envId={envId} fromId={item.id} draft={item} compare={compare} />
  </Drawer>;
}

function Simulator({ envId, fromId, draft, compare }: { compare?: boolean; envId: string; fromId: string | null; draft?: ResourceItem }) {
  const routes = useApi<ResourceList>(resourceReadPath(envId, 'routes'), !!envId, compare ? 0 : undefined);
  const context = useRouteContext();
  const { services, upstreams, configs, plugins, loading } = context;
  const [filled, setFilled] = useState<string>();
  const [request, setRequest] = useState<MatchRequest>(defaults);
  const [result, setResult] = useState<Awaited<ReturnType<typeof simulate>>>();
  const [online, setOnline] = useState<Awaited<ReturnType<typeof simulate>>>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const items = useMemo(() => {
    const indexed = routes.data?.items ?? [];
    return draft ? [draft, ...indexed.filter(item => item.id !== draft.id)] : indexed;
  }, [routes.data, draft]);
  const update = (key: keyof MatchRequest, value: string) => { setResult(undefined); setOnline(undefined); setRequest(current => ({ ...current, [key]: value })); };
  const preset = useCallback((id: string) => {
    const item = items.find((route) => route.id === id);
    if (!item) return;
    const found = resolveRouteInheritance(item.value, services, upstreams, configs, plugins);
    setRequest({ ...defaults, host: (found.hosts.value[0] ?? '').replace(/^\*\./, 'demo.'),
      uri: (listOrSingle(item.value, 'uris', 'uri')[0] ?? '/').replace(/\*$/, 'example'),
      method: strings(item.value.methods)[0] ?? 'GET' });
    setResult(undefined);
    setError('');
    setFilled(id);
  }, [items, services, upstreams, configs, plugins]);
  useEffect(() => {
    if (fromId && !filled && !loading) preset(fromId);
  }, [fromId, filled, loading, preset]);
  async function run() {
    if (!request.uri.startsWith('/')) { setError('URI 必须以 / 开头。'); return; }
    setPending(true); setError('');
    setResult(undefined); setOnline(undefined);
    try {
      if (compare && draft) {
        const pair = await compareSimulation(request, routes.data?.items ?? [], draft, services, upstreams, configs, plugins);
        setOnline(pair.online);
        setResult(pair.candidate);
      } else setResult(await simulate(request, items, services, upstreams, configs, plugins));
    }
    catch (cause) { setError(errorText(cause)); }
    finally { setPending(false); }
  }
  const input = (key: keyof MatchRequest, name: string, multiline = false, placeholder?: string) => <Field label={name}>{(id) => multiline ?
    <Input.TextArea id={id} rows={3} disabled={pending} value={request[key]} onChange={(event) => update(key, event.target.value)} placeholder={placeholder} /> :
    <Input id={id} disabled={pending} value={request[key]} onChange={(event) => update(key, event.target.value)} placeholder={placeholder} />}</Field>;
  const winner = result?.winner;
  return <>
    {!draft && <PageHeader title="本地匹配模拟"
      trail={[{ label: '路由管理' }, { label: '本地匹配模拟' }]} />}
    <div className="stack">
      <Alert showIcon type="info" message="本地静态模拟，不向网关发送真实请求" />
      {Boolean(draft?.value.filter_func || draft?.value.script || result?.uncertain || online?.uncertain) && <Alert showIcon type="warning" message="filter_func、script 或未知条件需网关验证" />}
      {(routes.error || context.errors.length > 0) && <RequestError error={routes.error ?? context.errors[0]} retry={() => { void routes.refetch(); void context.retry(); }} />}
      <div className={draft ? 'stack' : 'columns two'}>
        <Panel title="构造请求"><div className="stack">
          {!draft && <Field label="从路由填入请求样例">{(id) => <Select id={id} showSearch optionFilterProp="label" value={filled} disabled={pending}
            placeholder="选择当前环境的 HTTP 路由" options={items.map((item) => ({ value: item.id, label: label(item) + ' · ' + item.id }))} onChange={preset} />}</Field>}
          <div className="columns two">
            {input('host', 'Host', false, 'api.example.com')}{input('uri', '请求 URI')}
            <Field label="HTTP 方法">{(id) => <Select id={id} disabled={pending} value={request.method} options={methods.map((value) => ({ value }))}
              onChange={(value) => update('method', value)} />}</Field>
            {input('ip', '客户端 IP')}{input('port', '服务端口')}
            {input('query', '查询参数', false, 'cohort=beta')}
          </div>
          {input('headers', '请求头 · 每行一项', true, 'X-Cohort: beta')}{input('cookies', 'Cookie', false, 'session=example; region=cn')}
          {error && <Alert showIcon type="error" message={error} />}
          <Button type="primary" icon={<ExperimentOutlined aria-hidden="true"  />} loading={pending}
            disabled={routes.isFetching || context.loading || Boolean(routes.error) || context.errors.length > 0} onClick={() => void run()}>运行模拟</Button>
        </div></Panel>
        <Panel title="匹配结果"><div className="stack">
          {pending && <Busy />}
          {online && result && <Table size="small" rowKey="field" tableLayout="fixed" pagination={false}
            dataSource={simulationRows(online, result)} rowClassName={row => row.changed ? 'simulation-changed' : ''}
            columns={[
              { title: '对照项', width: '24%', render: (_, row) => <>{row.field} {row.changed && <Tag color="orange">变化</Tag>}</> },
              { title: '当前线上配置', dataIndex: 'online' }, { title: '当前草稿配置', dataIndex: 'candidate' },
            ]} />}
          {online && <h3>草稿命中详情</h3>}
          {!pending && result && (winner ? <>
            <Alert type={result.uncertain ? 'warning' : 'success'} showIcon message={winner.route === draft ? label(winner.route) :
              <ResourceLink type="routes" id={winner.route.id}>{label(winner.route)}</ResourceLink>}
              description={<Space wrap><Tag>P {winner.priority}</Tag><code>{winner.uri}</code><SourceBadge source={winner.effective.hosts.sourceType}>{winner.effective.hosts.sourceLabel}</SourceBadge></Space>} />
            <div><b>生效上游</b> <UpstreamLink upstream={winner.effective.upstream} /></div>
            <div><b>改写后 URI</b> <code>{result.rewritten}</code></div>
            {result.rewriteWarning && <Alert type="warning" showIcon message={result.rewriteWarning} />}
            <h3>生效插件栈</h3><PluginChain compact plugins={winner.effective.activePlugins} />
            {result.runners.length > 0 && <div><h3>其他满足条件的路由</h3><Space wrap>
              {result.runners.map((entry) => <ResourceLink key={entry.route.id} type="routes" id={entry.route.id}>{label(entry.route)} · P {entry.priority}</ResourceLink>)}
            </Space></div>}
          </> : <Alert showIcon type="warning" message="没有路由符合当前请求" />)}
          {!pending && !result && <span className="muted">填入请求后运行模拟。</span>}
        </div></Panel>
      </div>
      {result && result.rejected.length > 0 && <Panel title={`未命中的路由（${result.rejected.length}）`}>
        <Table rowKey={(entry) => entry.route.id} dataSource={result.rejected} size="small" columns={[
          { title: '路由', render: (_, entry) => entry.route === draft ? label(entry.route) : <ResourceLink type="routes" id={entry.route.id}>{label(entry.route)}</ResourceLink> },
          { title: '原因', dataIndex: 'reason' },
        ]} />
      </Panel>}
    </div>
  </>;
}
