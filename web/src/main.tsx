import '@ant-design/v5-patch-for-react-19';
import 'antd/dist/reset.css';
import './styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClientProvider } from '@tanstack/react-query';
import { createBrowserRouter, Link, RouterProvider } from 'react-router-dom';
import App from './App';
import { queryClient } from './api';
import { PageHeader } from './components/Common';
import { paths } from './navigation';
import { AuditLogsPage } from './pages/AuditLogsPage';
import { GenericResourcePage } from './pages/GenericResourcePage';
import { HttpRoutesPage } from './pages/HttpRoutesPage';
import { OverviewPage } from './pages/OverviewPage';
import { PluginCatalogPage } from './pages/PluginCatalogPage';
import { RouteDetailPage } from './pages/RouteDetailPage';
import { RouteEditorPage } from './pages/RouteEditorPage';
import { ServiceDetailPage } from './pages/ServiceDetailPage';
import { ServicesPage } from './pages/ServicesPage';
import { SettingsPage } from './pages/SettingsPage';
import { SimulatorPage } from './pages/SimulatorPage';
import { SnapshotsPage } from './pages/SnapshotsPage';
import { UpstreamDetailPage } from './pages/UpstreamDetailPage';
import { UpstreamEditorPage } from './pages/UpstreamEditorPage';
import { UpstreamsPage } from './pages/UpstreamsPage';
import type { NativeType } from './types';

const generic: NativeType[] = ['stream_routes', 'protos', 'consumers', 'consumer_groups', 'plugin_configs', 'global_rules', 'plugin_metadata', 'ssls', 'secrets'];
// Keep existing console bookmarks working with path-based OIDC callbacks.
const legacyPath = window.location.hash.slice(1);
if (window.location.pathname === '/' && legacyPath.startsWith('/') && !legacyPath.startsWith('//')) {
  const target = new URL(legacyPath, window.location.origin);
  if (target.origin === window.location.origin) {
    window.history.replaceState(window.history.state, '', target.href);
  }
}

const router = createBrowserRouter([{ path: '/', element: <App />,
  errorElement: <main className="main-area stack" role="alert"><h1>控制台页面暂时无法打开</h1>
    <button className="ant-btn" type="button" onClick={() => window.location.reload()}>重新加载</button></main>,
  children: [
  { index: true, element: <OverviewPage /> },
  { path: 'login', element: null },
  { path: 'routes', element: <HttpRoutesPage /> },
  { path: 'routes/detail/:id', element: <RouteDetailPage /> },
  { path: 'routes/edit/:id', element: <RouteEditorPage /> },
  { path: 'routes/new', element: <RouteEditorPage /> },
  { path: 'services', element: <ServicesPage /> },
  { path: 'services/detail/:id', element: <ServiceDetailPage /> },
  { path: 'upstreams', element: <UpstreamsPage /> },
  { path: 'upstreams/detail/:id', element: <UpstreamDetailPage /> },
  { path: 'upstreams/edit/:id', element: <UpstreamEditorPage /> },
  { path: 'upstreams/new', element: <UpstreamEditorPage /> },
  ...generic.map((type) => ({ path: paths[type], element: <GenericResourcePage key={type} type={type} /> })),
  { path: 'plugins', element: <PluginCatalogPage key="catalog" /> },
  { path: 'templates', element: <PluginCatalogPage key="templates" initialTab="templates" /> },
  { path: 'simulator', element: <SimulatorPage /> },
  { path: 'snapshots', element: <SnapshotsPage /> },
  { path: 'audit', element: <AuditLogsPage /> },
  { path: 'settings/environments', element: <SettingsPage section="environments" /> },
  { path: 'settings/transfer', element: <SettingsPage section="transfer" /> },
  { path: 'settings/users', element: <SettingsPage section="users" /> },
  { path: '*', element: <><PageHeader title="页面未找到" /><Link to="/">返回概览</Link></> },
] }]);

createRoot(document.getElementById('root')!).render(<StrictMode>
  <QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>
</StrictMode>);
