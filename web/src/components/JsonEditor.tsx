import { lazy, Suspense } from 'react';
import { useConsole } from '../context';
import type { MonacoProps } from './MonacoJson';
import { Busy } from './Common';

const Monaco = lazy(() => import('./MonacoJson'));
export function JsonEditor(props: MonacoProps) {
  const { dark } = useConsole();
  return <Suspense fallback={<Busy />}><Monaco {...props} dark={dark} /></Suspense>;
}
