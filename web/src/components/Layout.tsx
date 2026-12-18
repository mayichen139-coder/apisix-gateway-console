import {
  ApiOutlined, AppstoreOutlined, BranchesOutlined, ClusterOutlined, HistoryOutlined, LockOutlined,
  LogoutOutlined, MenuFoldOutlined, MenuUnfoldOutlined, MoonOutlined, ReloadOutlined, SearchOutlined, SettingOutlined,
  SunOutlined, TeamOutlined, WarningOutlined,
} from '@ant-design/icons';
import { App as AntApp, Alert, Button, Dropdown, Menu, Modal, Result, Select, Skeleton, Space, Tag, Tooltip, Watermark } from 'antd';
import type { MenuProps } from 'antd';
import { useIsFetching } from '@tanstack/react-query';
import { isValidElement, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { Link, Navigate, Outlet, useBlocker, useLocation, useNavigate } from 'react-router-dom';
import { api, queryClient, useApi, withQuery } from '../api';
import { Brand, DetailSkeleton, OverviewSkeleton, Panel, RequestError, TableSkeleton } from './Common';
import { canOpenPage, resourceKey } from '../navigation';
import { CommandPalette } from './CommandPalette';
import { ConsoleContext, useConsole } from '../context';
import type { AuthInfo, AuthSession, Environment, Items, User } from '../types';
import { displayLogin, errorText } from '../utils/json';
import { canManageEnvs, canReadEnv, canWriteEnv } from '../utils/perm';

function MenuLink({ to, children }: { to: string; children: string }) {
  const { envId } = useConsole();
  return <Link to={withQuery(to, { env: envId })}>{children}</Link>;
}
const modules: NonNullable<MenuProps['items']> = [
  { key: '/', icon: <AppstoreOutlined aria-hidden="true"  />, label: <MenuLink to="/">概览</MenuLink> },
  { key: 'routing', icon: <BranchesOutlined aria-hidden="true"  />, label: '路由管理', children: [
    { key: '/routes', label: <MenuLink to="/routes">HTTP 路由</MenuLink> },
    { key: '/stream-routes', label: <MenuLink to="/stream-routes">Stream 路由</MenuLink> },
    { key: '/simulator', label: <MenuLink to="/simulator">本地匹配模拟</MenuLink> },
  ] },
  { key: 'services', icon: <ClusterOutlined aria-hidden="true"  />, label: '服务与上游', children: [
    { key: '/services', label: <MenuLink to="/services">服务管理</MenuLink> },
    { key: '/upstreams', label: <MenuLink to="/upstreams">上游管理</MenuLink> },
    { key: '/protos', label: <MenuLink to="/protos">Proto 管理</MenuLink> },
  ] },
  { key: 'consumers', icon: <TeamOutlined aria-hidden="true"  />, label: '消费者', children: [
    { key: '/consumers', label: <MenuLink to="/consumers">消费者与凭证</MenuLink> },
    { key: '/consumer-groups', label: <MenuLink to="/consumer-groups">消费者分组</MenuLink> },
  ] },
  { key: 'plugins', icon: <ApiOutlined aria-hidden="true"  />, label: '插件与公共配置', children: [
    { key: '/plugins', label: <MenuLink to="/plugins">插件目录</MenuLink> },
    { key: '/plugin-configs', label: <MenuLink to="/plugin-configs">公共插件配置</MenuLink> },
    { key: '/global-rules', label: <MenuLink to="/global-rules">全局规则</MenuLink> },
    { key: '/plugin-metadata', label: <MenuLink to="/plugin-metadata">插件元数据</MenuLink> },
    { key: '/templates', label: <MenuLink to="/templates">配置模板</MenuLink> },
  ] },
  { key: 'certificates', icon: <LockOutlined aria-hidden="true"  />, label: '证书与密钥', children: [
    { key: '/ssls', label: <MenuLink to="/ssls">SSL 证书</MenuLink> },
    { key: '/secrets', label: <MenuLink to="/secrets">密钥管理</MenuLink> },
  ] },
  { key: 'history', icon: <HistoryOutlined aria-hidden="true"  />, label: '配置历史与回滚', children: [
    { key: '/snapshots', label: <MenuLink to="/snapshots">版本快照与回滚</MenuLink> },
    { key: '/audit', label: <MenuLink to="/audit">操作记录</MenuLink> },
  ] },
  { key: 'settings', icon: <SettingOutlined aria-hidden="true"  />, label: '环境与设置', children: [
    { key: '/settings/environments', label: <MenuLink to="/settings/environments">环境管理</MenuLink> },
    { key: '/settings/transfer', label: <MenuLink to="/settings/transfer">导入与导出</MenuLink> },
    { key: '/settings/users', label: <MenuLink to="/settings/users">认证与应急账号</MenuLink> },
  ] },
];
const sectionFor = (path: string) => modules.find((entry) => entry && 'children' in entry &&
  entry.children?.some((child) => child && String(child.key) === path))?.key as string | undefined;

function visibleMenus(user: User): NonNullable<MenuProps['items']> {
  return modules.flatMap<NonNullable<MenuProps['items']>[number]>((item) => {
    if (!item) return [];
    if ('children' in item) {
      const children = item.children?.filter((child) => child && canOpenPage(user, String(child.key)));
      return children?.length ? [{ ...item, children }] : [];
    }
    return canOpenPage(user, String(item.key)) ? [item] : [];
  });
}

function todayStamp() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function Layout({ user, authAdminURL, dark, toggleTheme }: {
  user: User; authAdminURL: string; dark: boolean; toggleTheme: () => void;
}) {
  const { modal, message } = AntApp.useApp();
  const [today, setToday] = useState(todayStamp);
  useEffect(() => {
    const timer = window.setInterval(() => {
      const next = todayStamp();
      setToday((prev) => (prev === next ? prev : next));
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const environments = useApi<Items<Environment>>('/envs', true, 5 * 60_000);
  const authInfo = useApi<AuthInfo>('/auth/info', true, 5 * 60_000);
  const watermarkEnabled = Boolean(authInfo.data?.watermark_enabled);
  const fetching = useIsFetching({ predicate: ({ queryKey }) => queryKey[0] !== '/auth/me' && queryKey[0] !== '/auth/info' }) > 0;
  const [selected, setSelected] = useState(() => localStorage.getItem('apisix-env') ?? '');
  const [collapsed, setCollapsed] = useState(() => window.innerWidth < 1050 || localStorage.getItem('apisix-sidebar') === 'collapsed');
  const [mobileOpen, setMobileOpen] = useState(false);
  const [command, setCommand] = useState(false);
  const searchButton = useRef<HTMLButtonElement>(null);
  const dirty = useRef(new Set<string>());
  const setDirty = useCallback((key: string, value: boolean) => {
    if (value) dirty.current.add(key); else dirty.current.delete(key);
  }, []);
  const navigate = useNavigate();
  const location = useLocation();
  const active = location.pathname.startsWith('/settings/') ? location.pathname : '/' + (location.pathname.split('/')[1] ?? '');
  const group = sectionFor(active);
  const [openKeys, setOpenKeys] = useState<string[]>(group ? [group] : []);
  useEffect(() => { setOpenKeys(group ? [group] : []); }, [group]);
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileOpen(false);
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault(); setCommand(true);
      }
    };
    const guard = (event: BeforeUnloadEvent) => { if (dirty.current.size) event.preventDefault(); };
    window.addEventListener('keydown', listener);
    window.addEventListener('beforeunload', guard);
    return () => { window.removeEventListener('keydown', listener); window.removeEventListener('beforeunload', guard); };
  }, []);
  const envs = (environments.data?.items ?? []).filter((item) => canReadEnv(user, item.id));
  const menus = visibleMenus(user);
  const startPage = menus.flatMap((item) => item && 'children' in item ? (item.children ?? []) : [item])
    .find((item) => item && String(item.key).startsWith('/'));
  const home = startPage ? String(startPage.key) : '/';
  const visible = canOpenPage(user, active);
  const linkedEnv = new URLSearchParams(location.search).get('env');
  const env = linkedEnv !== null ? envs.find(item => item.id === linkedEnv) :
    envs.find(item => item.id === selected) ?? envs.find(item => item.env_type === 'test') ?? envs[0];
  const role = user.auth_source === 'oidc'
    ? canManageEnvs(user) ? 'Admin' : env ? user.env_roles?.[env.id] ?? 'Viewer' : user.global_role
    : user.global_role === 'Admin' ? 'Admin' : user.env_roles?.[env?.id ?? ''] || user.global_role;
  const envId = env?.id ?? '';
  useEffect(() => {
    if (linkedEnv && linkedEnv === envId) {
      setSelected(envId);
      localStorage.setItem('apisix-env', envId);
    }
  }, [envId, linkedEnv]);
  const pageKey = resourceKey(location, envId);
  const blocker = useBlocker(({ nextLocation }) =>
    dirty.current.size > 0 && resourceKey(nextLocation, envId) !== pageKey);
  useEffect(() => { window.scrollTo(0, 0); }, [pageKey]);
  function switchEnv(id: string) {
    if (id === envId) return;
    const params = new URLSearchParams(location.search);
    params.set('env', id);
    navigate({ pathname: location.pathname, search: params.toString() }, { replace: true });
    setCommand(false);
  }
  const [refreshing, setRefreshing] = useState(false);
  async function refreshPermissions() {
    setRefreshing(true);
    try {
      await queryClient.cancelQueries({ queryKey: ['/auth/me'] });
      const session = await api<AuthSession>('/auth/refresh-permissions', { method: 'POST' });
      queryClient.setQueryData(['/auth/me'], session);
      await queryClient.invalidateQueries({ queryKey: ['/envs'] });
      void message.success('权限已刷新');
    } catch (cause) {
      void message.error(errorText(cause));
    } finally {
      setRefreshing(false);
    }
  }
  async function logout() {
    let result: { logout_url?: string };
    try { result = await api('/auth/logout', { method: 'POST' }); }
    catch { void message.error('退出失败，请重试。'); return; }
    dirty.current.clear();
    await queryClient.cancelQueries();
    if (result.logout_url) {
      try { sessionStorage.setItem('apisix-logged-out', '1'); } catch { /* ignore */ }
      window.location.replace(result.logout_url);
      return;
    }
    navigate('/login?logged_out=1', { replace: true });
    queryClient.removeQueries({ predicate: ({ queryKey }) => queryKey[0] !== '/auth/me' });
    queryClient.setQueryData(['/auth/me'], null);
  }
  const source = user.auth_source === 'oidc' ? '统一认证' : '本地应急';
  const cleanLogin = displayLogin(user.login);
  const displayName = displayLogin(user.display_name) || cleanLogin;
  const account: MenuProps['items'] = [
    { key: 'identity', disabled: true, label: <span>{cleanLogin} · {role}</span> },
    ...(user.auth_source === 'oidc' ? [{
      key: 'refresh', icon: <ReloadOutlined aria-hidden="true" />, disabled: refreshing,
      label: refreshing ? '正在刷新权限…' : '刷新权限', onClick: () => void refreshPermissions(),
    }] : []),
    { key: 'logout', icon: <LogoutOutlined aria-hidden="true" />, label: '退出登录', onClick: () => {
      if (dirty.current.size) modal.confirm({ title: '退出会丢弃未保存的草稿', cancelText: '继续编辑', okText: '放弃并退出', autoFocusButton: 'cancel', onOk: logout });
      else void logout();
    } },
  ];
  const shared = { env, envs, envId, user, role, canWrite: canWriteEnv(user, envId), dark, setDirty };
  const pageCommands = menus.flatMap((item) => item && 'children' in item ? (item.children ?? []) : [item])
    .flatMap((item) => item && 'label' in item && isValidElement<{ children: string }>(item.label) ?
      [{ to: withQuery(String(item.key), { env: envId }), title: item.label.props.children }] : []);
  const watermarkUser = displayName && displayName !== cleanLogin
    ? `${displayName} (${cleanLogin})`
    : displayName || cleanLogin;
  const shell = <div className="console-shell">
      <div className={`route-progress ${fetching ? 'active' : ''}`} role="progressbar" aria-hidden={!fetching} aria-label="页面数据加载中" />
      <header className="topbar">
        <div className="topbar-start">
          <Button type="text" aria-label="折叠或展开侧栏" aria-controls="console-sidebar" icon={collapsed ? <MenuUnfoldOutlined aria-hidden="true"  /> : <MenuFoldOutlined aria-hidden="true"  />}
            onClick={() => {
              if (window.innerWidth <= 700) { setMobileOpen((value) => !value); return; }
              localStorage.setItem('apisix-sidebar', collapsed ? 'expanded' : 'collapsed'); setCollapsed(!collapsed);
            }} />
          {authAdminURL ? <Tooltip title="前往认证中心">
            <a className="brand-link" href={authAdminURL} target="_blank" rel="noopener noreferrer" aria-label="前往认证中心"><Brand /></a>
          </Tooltip> : <Link className="brand-link" to={withQuery(home, { env: envId })} aria-label="APISIX Gateway Console 首页"><Brand /></Link>}
          {env && <div className={'env-picker ' + env.env_type}><span className="status-dot" /><Select aria-label="切换目标网关环境" variant="borderless"
            value={envId} onChange={switchEnv} options={envs.map((item) => ({
              value: item.id, label: `${item.env_type.toUpperCase()} · ${item.name.replace(/^(PROD|TEST)\s*[·:—-]?\s*/i, '')}`,
            }))} popupMatchSelectWidth={false} virtual={false} /></div>}
        </div>
        <div className="topbar-end">
          <Button ref={searchButton} className="command-trigger" icon={<SearchOutlined aria-hidden="true"  />} aria-label="打开全局搜索" disabled={!envId}
            onClick={() => setCommand(true)}><span className="command-trigger-content"><span>搜索路由 / 服务 / 上游 / 插件…</span><kbd>{/Mac|iPhone/.test(navigator.platform) ? '⌘K' : 'Ctrl K'}</kbd></span></Button>
          <Dropdown menu={{ items: account }} trigger={['click']}><Button type="text" aria-label={`用户菜单 · ${source} · ${role}`} className="account-button">
            <span className="account-avatar">{displayName.slice(0, 1)}</span>
            <span className="account-name">{displayName}</span><Tag color={user.auth_source === 'oidc' ? 'blue' : 'default'}>{source}</Tag>
          </Button></Dropdown>
          <Button type="text" icon={dark ? <SunOutlined aria-hidden="true"  /> : <MoonOutlined aria-hidden="true"  />} onClick={toggleTheme} aria-label={dark ? '切换浅色主题' : '切换深色主题'} />
        </div>
      </header>
      {env?.env_type === 'prod' && <div className="production-strip" role="status">
        <div className="production-message"><span className="production-label"><WarningOutlined aria-hidden="true" /> PRODUCTION</span>
          <span title={`生产环境 · ${env.name} · 保存经 Admin API 直接生效`}>生产环境 · {env.name} · 保存经 Admin API 直接生效</span></div>
        <Space className="production-links">{shared.canWrite && canOpenPage(user, '/snapshots') && <Link to={withQuery('/snapshots', { env: envId })}>快速回滚</Link>}
          {canOpenPage(user, '/settings/environments') && <Link to={withQuery('/settings/environments', { env: envId })}>节点探测</Link>}</Space>
      </div>}
      <div className="body-frame">
        {mobileOpen && <button className="mobile-scrim" aria-label="关闭侧栏" onClick={() => setMobileOpen(false)} />}
        <aside id="console-sidebar" className={`sidebar ${collapsed ? 'collapsed' : ''} ${mobileOpen ? 'mobile-open' : ''}`}>
          <nav aria-label="主导航"><Menu mode="inline" items={menus} inlineCollapsed={collapsed && !mobileOpen}
            selectedKeys={[active]} openKeys={collapsed && !mobileOpen ? undefined : openKeys}
            onOpenChange={setOpenKeys} onClick={() => setMobileOpen(false)} /></nav>
          <div className="sidebar-note" title="APISIX Admin API"><span className="status-dot" /><span>APISIX Admin API</span></div>
        </aside>
        <main className="main-area" id="main-content">
          {environments.isLoading ? <PageSkeleton path={location.pathname} /> : environments.error ? <RequestError error={environments.error} retry={environments.refetch} /> :
            linkedEnv !== null && !env ? <Alert type="error" showIcon message="目标环境不存在或无访问权限"
              action={envs.length > 0 && <Select placeholder="选择环境" onChange={switchEnv}
                options={envs.map(item => ({ value: item.id, label: item.name }))} />} /> :
            (location.pathname === '/login' || (!visible && location.pathname === '/')) && home !== location.pathname ?
              <Navigate to={withQuery(home, { env: envId })} replace /> :
            !visible ? <Alert showIcon type="info" message="当前账号没有此页面的访问权限"
              action={startPage && <Link to={withQuery(home, { env: envId })}>前往可用页面</Link>} /> :
            !env && !['/settings/environments', '/settings/users'].includes(location.pathname) ?
              <Panel className="resource-result"><Result icon={<ClusterOutlined />} title="尚未接入 APISIX 集群"
                subTitle="添加一个或多个 Apache APISIX Admin API 环境，即可开始管理路由、服务、上游与版本快照。"
                extra={canOpenPage(user, '/settings/environments') && <Button type="primary" onClick={() => navigate('/settings/environments')}>接入首个 APISIX 集群</Button>} /></Panel> :
              <div className="page-stage" key={location.pathname.endsWith('/new') ? pageKey : JSON.stringify([envId, location.pathname])}>
                <Suspense fallback={<PageSkeleton path={location.pathname} />}><Outlet /></Suspense>
              </div>}
        </main>
      </div>
    </div>;
  return <ConsoleContext.Provider value={shared}>
    {watermarkEnabled ? <Watermark inherit style={{ overflow: 'clip' }} zIndex={100} rotate={-22} gap={[150, 120]} content={[watermarkUser, today]}
      font={{ fontSize: 13, color: dark ? 'rgba(241, 245, 249, 0.065)' : 'rgba(15, 23, 42, 0.065)' }}>{shell}</Watermark> : shell}
    {command && envId && <CommandPalette pages={pageCommands} switchEnv={switchEnv} onClose={() => { setCommand(false); window.setTimeout(() => searchButton.current?.focus(), 0); }} />}
    <Modal title="离开当前页面并丢弃草稿？" open={blocker.state === 'blocked'} okText="放弃草稿" cancelText="继续编辑"
      onCancel={() => blocker.reset?.()} onOk={() => { dirty.current.clear(); blocker.proceed?.(); }} />
  </ConsoleContext.Provider>;
}

function PageSkeleton({ path }: { path: string }) {
  const editor = /^\/(routes|upstreams)\/(edit|new)(\/|$)/.test(path);
  const detail = /^\/(routes|services|upstreams)\/detail\//.test(path);
  return <div className="stack">
    <div className="skeleton-heading" aria-hidden="true"><Skeleton active paragraph={{ rows: 1 }} /></div>
    {path === '/' ? <OverviewSkeleton /> : editor || detail ? <DetailSkeleton editor={editor} /> : <Panel className="table-panel"><TableSkeleton /></Panel>}
  </div>;
}
