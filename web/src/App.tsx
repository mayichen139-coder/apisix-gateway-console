import { App as AntApp, ConfigProvider, Skeleton, theme } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { useEffect, useState } from 'react';
import { ApiError, useSession } from './api';
import { Brand, Panel, RequestError } from './components/Common';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/LoginPage';

export default function App() {
  const [dark, setDark] = useState(() => localStorage.getItem('apisix-theme') === 'dark');
  const session = useSession();
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    localStorage.setItem('apisix-theme', dark ? 'dark' : 'light');
  }, [dark]);
  const toggleTheme = () => setDark((value) => !value);
  const loginError = session.error instanceof ApiError && session.error.status === 401;
  const revoked = session.error instanceof ApiError && session.error.payload.code === 'OIDC_SESSION_REVOKED';
  const unavailable = session.error instanceof ApiError && session.error.payload.code === 'AUTH_UPSTREAM_UNAVAILABLE';
  return <ConfigProvider locale={zhCN} button={{ autoInsertSpace: false }} theme={{
    algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
    token: {
      colorPrimary: dark ? '#78acff' : '#2563eb', colorLink: dark ? '#78acff' : '#2563eb', colorBgLayout: dark ? '#080d19' : '#f4f6fa',
      colorBgContainer: dark ? '#0f172a' : '#ffffff', colorText: dark ? '#f1f5f9' : '#0f172a',
      colorTextSecondary: dark ? '#a9b8cf' : '#475569', colorBorderSecondary: dark ? '#1e293b' : '#e2e8f0',
      fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif',
      fontSize: 13, borderRadius: 8,
    },
    components: { Button: { colorPrimary: '#2563eb', colorPrimaryHover: '#1d4ed8', colorPrimaryActive: '#1e40af' },
      Card: { headerHeightSM: 44, paddingSM: 16 }, Table: { headerBg: dark ? '#121c30' : '#f8fafc' },
      Menu: { itemHeight: 36, itemMarginInline: 8, collapsedWidth: 56,
        itemSelectedColor: dark ? '#a9caff' : '#1d4ed8', itemSelectedBg: dark ? '#182959' : '#eff6ff' } },
  }}>
    <AntApp className="ant-root" message={{ top: 106, maxCount: 2 }}>
      {session.isLoading ? <div className="session-skeleton" role="status" aria-label="正在读取会话">
        <Panel><Brand /><Skeleton active paragraph={{ rows: 4 }} /></Panel></div> : !session.error && session.data?.user ?
        <Layout user={session.data.user} authAdminURL={session.data.auth_admin_url} dark={dark} toggleTheme={toggleTheme} /> : session.error && !loginError ?
          <><div className="login-unavailable"><RequestError error={session.error} retry={session.refetch} /></div><LoginPage upstreamUnavailable={unavailable} /></> :
          <LoginPage expired={loginError && Boolean(session.data)} revoked={revoked} />}
    </AntApp>
  </ConfigProvider>;
}
