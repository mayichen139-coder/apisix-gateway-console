import { LockOutlined, UnlockOutlined } from '@ant-design/icons';
import { Button, Tooltip } from 'antd';
import { useSearchParams } from 'react-router-dom';
import { useConsole } from '../context';
import type { ResourceDraft } from './ResourceDraft';

// Edit intent belongs to the current resource URL. Tabs and the lock never replace its draft.
export function useWorkbenchLock(creating: boolean, draft: ResourceDraft) {
  const { canWrite, envId } = useConsole();
  const [params, setParams] = useSearchParams();
  const readOnly = !canWrite || !(creating || draft.dirty || params.has('edit') || params.get('plugin'));

  function navigate(editing: boolean, tab?: string) {
    const next = new URLSearchParams(params);
    next.set('env', envId);
    if (tab) next.set('tab', tab);
    if (canWrite && editing) next.set('edit', 'all');
    else {
      next.delete('edit');
      next.delete('plugin');
    }
    setParams(next, { replace: true });
  }
  function selectTab(key: string, unlock = false) {
    if (draft.parseError || draft.invalidFields.length) return;
    navigate(unlock || !readOnly, key);
  }
  const lockButton = canWrite && !creating && <Tooltip title={draft.dirty ? '请先保存或放弃修改' : undefined}>
    <Button type={readOnly ? 'primary' : 'default'} disabled={draft.dirty}
      icon={readOnly ? <UnlockOutlined aria-hidden /> : <LockOutlined aria-hidden />}
      onClick={() => navigate(readOnly)}>{readOnly ? '解锁编辑' : '锁定只读'}</Button>
  </Tooltip>;
  return { readOnly, lockButton, selectTab };
}
