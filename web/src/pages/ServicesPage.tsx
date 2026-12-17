import { useConsole } from '../context';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ResourceJsonDrawer } from '../components/ResourceJsonDrawer';
import { MutationConfirmModal } from '../components/MutationConfirmModal';
import type { ResourceChange } from '../components/MutationConfirmModal';
import { ResourceInventory } from '../components/ResourceInventory';
import { ResourceLink } from '../components/Common';
import { detailPath } from '../navigation';
import { listOrSingle, object, str } from '../utils/json';

export function ServicesPage() {
  const { envId } = useConsole();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [change, setChange] = useState<ResourceChange>();
  return <>
    <ResourceInventory type="services" title="服务管理" newAction={() => setOpen(true)}
      fields={[
        { title: '默认 Upstream', render: (_, item) => item.value.upstream_id ? <ResourceLink type="upstreams" id={str(item.value.upstream_id)} /> : item.value.upstream ? '内嵌上游' : '—' },
        { title: 'Host', render: (_, item) => <code>{listOrSingle(item.value, 'hosts', 'host').join(', ') || '*'}</code> },
        { title: '公共插件', render: (_, item) => Object.keys(object(item.value.plugins)).map((name) => <span className="pill plugin-pill inherited" key={name}>{name}</span>) },
      ]} />
    <ResourceJsonDrawer type="services" open={open} onClose={() => setOpen(false)} onRequest={setChange} />
    <MutationConfirmModal change={change} onClose={() => setChange(undefined)} onDone={(result) => {
      setOpen(false);
      const id = result.item?.id ?? change?.id;
      if (id) window.setTimeout(() => navigate(detailPath('services', id, envId)), 0);
    }} />
  </>;
}
