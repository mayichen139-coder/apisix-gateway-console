import { Alert, Button, Modal, Space } from 'antd';
import { Link } from 'react-router-dom';
import { useConsole } from '../context';
import { detailPath } from '../navigation';
import type { EffectivePlugin } from '../utils/inheritance';
import { DiffViewer } from './DiffViewer';
import { EnvironmentBadge } from './Common';

export function ServicePluginDiffModal({ plugin, serviceId, onClose }: { plugin?: EffectivePlugin; serviceId?: string; onClose: () => void }) {
  const { env } = useConsole();
  const serviceBaseline = plugin?.serviceCfg !== undefined;
  const baseline = serviceBaseline ? 'Service' : 'Plugin Config';
  return plugin && <Modal open width={920} title={<Space wrap>插件覆盖对比 · {plugin.name}<EnvironmentBadge env={env} /></Space>}
    onCancel={onClose} footer={<Space>
      <Button onClick={onClose}>关闭</Button>
      {serviceBaseline && serviceId && <Link className="ant-btn ant-btn-primary" to={detailPath('services', serviceId)} onClick={onClose}>查看 Service 详情</Link>}
    </Space>}>
    <div className="stack">
      <Alert showIcon type="warning" message={`当前路由覆盖了 ${baseline} 的同名插件`} />
      <DiffViewer key={plugin.name} before={serviceBaseline ? plugin.serviceCfg : plugin.pcCfg} after={plugin.routeCfg}
        beforeTitle={baseline + ' 插件原配置'} afterTitle="Route 插件配置" sideBySide />
    </div>
  </Modal>;
}
