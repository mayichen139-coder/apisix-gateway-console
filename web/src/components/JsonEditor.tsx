import { lazy, Suspense } from 'react';
import { useConsole } from '../context';
import type { MonacoProps } from './MonacoJson';
import { useReadOnly } from './EditorFields';
import { Busy } from './Common';

const Monaco = lazy(() => import('./MonacoJson'));
export function JsonEditor(props: MonacoProps) {
  const readOnly = useReadOnly();
  const { dark } = useConsole();
  return <Suspense fallback={<Busy />}><Monaco {...props} onChange={readOnly ? undefined : props.onChange} dark={dark} /></Suspense>;
}
