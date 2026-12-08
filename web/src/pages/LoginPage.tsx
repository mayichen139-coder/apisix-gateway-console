import { ApiOutlined, ArrowRightOutlined, ClusterOutlined, DatabaseOutlined, ReloadOutlined, SafetyCertificateOutlined } from '@ant-design/icons';
import { Alert, Button, Form, Input, Skeleton, Spin } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api, queryClient, useApi, withQuery } from '../api';
import { Brand, GatewayLogo } from '../components/Common';
import type { AuthInfo, AuthSession } from '../types';
import { errorText } from '../utils/json';

const demos = [['admin', 'Admin@123456', '管理员'], ['operator', 'Operator@123456', '运维'], ['viewer', 'Viewer@123456', '只读']];
const authErrors: Record<string, string> = {
  oidc_state_invalid: '统一认证登录请求已失效，请重新发起登录。',
  oidc_no_access: '当前账号没有网关控制台访问权限，请联系管理员授权。',
  oidc_exchange_failed: '统一认证登录校验失败，请重试。',
  oidc_upstream_unavailable: '统一认证服务暂不可用，已自动切换为本地账号密码登录。',
  account_disabled: '该统一认证账号已停用，请联系管理员。',
};

function loginTarget(path: string) {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return '/';
  const target = new URL(path, window.location.origin);
  return target.origin === window.location.origin && target.pathname !== '/login'
    ? target.pathname + target.search + target.hash : '/';
}

export function LoginPage({ expired, revoked, upstreamUnavailable }: {
  expired?: boolean; revoked?: boolean; upstreamUnavailable?: boolean;
}) {
  const [form] = Form.useForm<{ login: string; password: string }>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const location = useLocation();
  const navigate = useNavigate();
  const [localOpen, setLocalOpen] = useState<boolean>();
  const [rpLoggedOut] = useState(() => {
    try { return sessionStorage.getItem('apisix-logged-out') === '1'; } catch { return false; }
  });
  const redirecting = useRef(false);
  const info = useApi<AuthInfo>('/auth/info');
  const query = new URLSearchParams(location.search);
  const authError = query.get('auth_error');
  const forceLocal = query.get('local') === '1' || query.get('mode') === 'local';
  const loggedOut = query.get('logged_out') === '1' || query.get('state') === 'logged_out' || (location.pathname === '/login' && rpLoggedOut);
  const oidcEnabled = info.data?.oidc_enabled ?? false;
  const unhealthy = Boolean(upstreamUnavailable || authError === 'oidc_upstream_unavailable' || (oidcEnabled && info.data?.oidc_healthy === false));
  const message = authError ? authErrors[authError] ?? '统一认证登录失败，请重试。' :
    revoked ? '统一认证账号已失去网关控制台访问权限。' : '';
  const returnTo = loginTarget(query.get('return_to') ?? (location.pathname + location.search));
  const ssoLoginURL = withQuery('/api/v1/auth/oidc/login', { return_to: returnTo });
  const shouldAutoSSO = info.isSuccess && oidcEnabled && !unhealthy && !authError && !revoked && !forceLocal && !loggedOut;
  const waitingForSSO = (info.isLoading && !forceLocal && !unhealthy && !authError) || shouldAutoSSO;
  const showLocalToggle = oidcEnabled && !unhealthy && (info.data?.local_login_enabled || Boolean(authError) || revoked || forceLocal);
  const showForm = !waitingForSSO && (!oidcEnabled || unhealthy || forceLocal ||
    (showLocalToggle && (localOpen ?? (Boolean(authError) || revoked))));
  const demoMode = Boolean(info.data?.demo_mode);

  useEffect(() => {
    if (rpLoggedOut) {
      try { sessionStorage.removeItem('apisix-logged-out'); } catch { /* ignore */ }
    }
  }, [rpLoggedOut]);

  useEffect(() => {
    if (!shouldAutoSSO || redirecting.current) return;
    redirecting.current = true;
    window.location.replace(ssoLoginURL);
  }, [shouldAutoSSO, ssoLoginURL]);

  async function submit(values: { login: string; password: string }) {
    setPending(true);
    setError('');
    try {
      const result = await api<AuthSession>('/auth/login', { method: 'POST', body: values });
      await queryClient.cancelQueries({ queryKey: ['/auth/me'] });
      queryClient.removeQueries({ predicate: ({ queryKey }) => queryKey[0] !== '/auth/me' && queryKey[0] !== '/auth/info' });
      queryClient.setQueryData(['/auth/me'], result);
      void navigate(returnTo, { replace: true });
    } catch (cause) { setError(errorText(cause)); }
    finally { setPending(false); }
  }
  return <main className="login-shell">
    <section className="login-product"><Brand /><div><span className="login-icon"><GatewayLogo size={48} /></span>
      <h1>网关配置管理</h1><p>在同一工作台查看路由继承、校验配置变更与恢复历史版本。</p>
      <div className="login-benefits">
        <span><ApiOutlined aria-hidden="true" /> 多环境统一管理</span>
        <span><DatabaseOutlined aria-hidden="true" /> 版本快照与一键回滚</span>
        <span><ClusterOutlined aria-hidden="true" /> 高可用节点探测</span>
      </div>
    </div><span className="login-footer mono">APISIX 3.15.0 · Admin API</span></section>
    <section className="login-form"><div className="login-mobile-brand"><Brand /></div>
      {waitingForSSO ? <div className="stack" role="status" aria-live="polite" style={{ padding: '24px 0' }}>
        <h2>正在连接{info.data?.oidc_display_name || 'OIDC 单点登录'}</h2>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 0' }}>
          <Spin />
          <span className="muted">{shouldAutoSSO ? '正在前往统一认证中心…' : '正在检测认证服务…'}</span>
        </div>
        <Button type="link" style={{ paddingInline: 0, alignSelf: 'flex-start' }}
          onClick={() => void navigate('/login?local=1', { replace: true })}>
          改用本地应急账号登录
        </Button>
      </div> : <>
        <h2>登录控制台</h2>
        {message ? <Alert showIcon type="error" message={message} /> :
          loggedOut ? <Alert showIcon type="info" message="您已安全退出登录。" /> :
          expired ? <Alert showIcon type="info" message="会话已结束，请重新登录。" /> : null}
        {oidcEnabled && unhealthy && <Alert showIcon type="warning"
          message="统一认证服务暂不可用，已自动切换为本地账号密码登录"
          action={<Button size="small" icon={<ReloadOutlined aria-hidden="true" />} loading={info.isFetching}
            onClick={() => void info.refetch()}>重试</Button>} />}
        {oidcEnabled && !unhealthy && <div className="stack">
          <Button type="primary" size="large" block href={ssoLoginURL}>
            使用{info.data?.oidc_display_name || 'OIDC 单点登录'}登录 <ArrowRightOutlined aria-hidden="true" />
          </Button>
          {showLocalToggle && <Button type="link" block aria-expanded={Boolean(showForm)} aria-controls="local-login-form"
            onClick={() => setLocalOpen(!showForm)}>本地应急账号登录（认证平台异常时使用）</Button>}
        </div>}
        <div id="local-login-form" hidden={!showForm}>
          {error && <Alert showIcon type="error" message={error} />}
          <Form form={form} layout="vertical" onFinish={submit} requiredMark={false}>
            <Form.Item label="账号" name="login" rules={[{ required: true, message: '请输入账号' }]}><Input size="large" autoComplete="username" /></Form.Item>
            <Form.Item label="密码" name="password" rules={[{ required: true, message: '请输入密码' }]}><Input.Password size="large" autoComplete="current-password" /></Form.Item>
            <Button type="primary" htmlType="submit" size="large" block loading={pending}>登录 <ArrowRightOutlined aria-hidden="true" /></Button>
          </Form>
          {info.isLoading ? <div className="login-security" role="status" aria-label="正在读取登录配置"><Skeleton active paragraph={{ rows: 1 }} /></div> :
            demoMode ? <div className="demo-accounts"><strong>演示账号</strong>{demos.map(([login, password, role]) =>
            <button className="demo-row" type="button" key={login} onClick={() => form.setFieldsValue({ login, password })}>
              <span>{role}</span><code>{login} / {password}</code></button>)}</div> :
            <div className="login-security"><SafetyCertificateOutlined aria-hidden="true" /><div>
              <strong>本地 RBAC 安全认证</strong>
            </div></div>}
        </div>
      </>}
    </section>
  </main>;
}
