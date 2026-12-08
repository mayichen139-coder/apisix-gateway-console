import { useMemo, useState } from 'react';
import { Checkbox, Segmented } from 'antd';
import type { Json } from '../types';
import { computeLineDiff } from '../utils/inheritance';
import { mask } from '../utils/json';
import { JsonCode } from './Common';

export function DiffViewer({ before, after, beforeTitle = '当前线上', afterTitle = '拟保存', sideBySide = false }: {
  before?: Json; after?: Json; beforeTitle?: string; afterTitle?: string; sideBySide?: boolean;
}) {
  const [mode, setMode] = useState<'统一视图' | '并排视图'>(sideBySide ? '并排视图' : '统一视图');
  const [changesOnly, setChangesOnly] = useState(true);
  const lines = useMemo(() => computeLineDiff(mask(before, true), mask(after, true)), [before, after]);
  const changed = lines.some((line) => line.type !== 'ctx');
  const visible = lines.filter((line, index) => !changesOnly || line.type !== 'ctx' ||
    lines.slice(Math.max(index - 2, 0), index + 3).some((neighbor) => neighbor.type !== 'ctx'));
  const omitted = lines.length - visible.length;
  return <div className="stack diff-view">
    <div className="toolbar spread"><div className="diff-legend"><span>{beforeTitle}</span><span aria-hidden>→</span><span>{afterTitle}</span></div>
      <Segmented size="small" value={mode} options={['统一视图', '并排视图']} onChange={setMode} /></div>
    {!changed && <div className="diff-empty">可见配置无差异</div>}
    {mode === '并排视图' ? <div className="columns two"><JsonCode value={before} /><JsonCode value={after} /></div> : changed &&
      <div className="diff-box" tabIndex={0} aria-label="JSON 差异">
        {visible.map((line) => <div className={'diff-line ' + line.type} key={line.type + ':' + (line.before ?? '') + ':' + (line.after ?? '')}>
          <span className="diff-no">{line.before ?? ''}</span><span className="diff-no">{line.after ?? ''}</span>
          <span className="diff-sign">{line.type === 'add' ? '+' : line.type === 'del' ? '−' : ' '}</span>
          <code>{line.text}</code>
        </div>)}
      </div>}
    {changed && mode === '统一视图' && <Checkbox checked={changesOnly} onChange={(event) => setChangesOnly(event.target.checked)}>折叠未变行{omitted ? `（${omitted} 行）` : ''}</Checkbox>}
  </div>;
}
