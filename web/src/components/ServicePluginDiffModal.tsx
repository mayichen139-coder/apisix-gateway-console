import { Alert, Button, Modal, Space } from 'antd';
import { Link } from 'react-router-dom';
import { useConsole } from '../context';
import { detailPath } from '../navigation';
import type { EffectivePlugin } from '../utils/inheritance';
import { DiffViewer } from './DiffViewer';
import { EnvironmentBadge } from './Common';

export function ServicePluginDiffModal({ plugin, onClose }: { plugin?: EffectivePlugin; onClose: () => void }) {
  const { env, envId } = useConsole();
  if (!plugin?.baseline) return null;
  const { type, id, name, config } = plugin.baseline;
  const source = (type === 'plugin_configs' ? 'Plugin Config' : 'Service') + ' · ' + name;
  return <Modal open width={920} title={<Space wrap>插件覆盖对比 · {plugin.name}<EnvironmentBadge env={env} /></Space>}
    onCancel={onClose} footer={<Space>
      <Button onClick={onClose}>关闭</Button>
      <Link className="ant-btn ant-btn-primary" to={detailPath(type, id, envId)} onClick={onClose}>查看来源</Link>
    </Space>}>
    <div className="stack">
      <Alert showIcon type="warning" message={`移除本地覆写后生效：${source}`} />
      <DiffViewer key={plugin.name} before={config} after={plugin.routeCfg}
        beforeTitle={source} afterTitle="Route 插件配置" sideBySide />
    </div>
  </Modal>;
}
