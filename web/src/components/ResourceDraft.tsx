import { Alert, Segmented, Space } from 'antd';
import { useState } from 'react';
import type { Json, JsonObject } from '../types';
import { change, errorText, parseObject, pretty } from '../utils/json';
import { useDirty } from '../context';

export function useResourceDraft(initial: JsonObject, initialId: string, trackChanges = true) {
  const [id, setId] = useState(initialId);
  const [doc, setDoc] = useState(initial);
  const [text, setText] = useState(() => pretty(initial));
  const [mode, setMode] = useState<'表单模式' | 'JSON 模式'>('表单模式');
  const [parseError, setParseError] = useState('');
  const [invalidFields, setInvalidFields] = useState<string[]>([]);
  const dirty = pretty(doc) !== pretty(initial) || id !== initialId || Boolean(parseError || invalidFields.length);
  const clearDirty = useDirty(trackChanges && dirty);
  function updateText(next: string) {
    setText(next);
    try { setDoc(parseObject(next)); setParseError(''); }
    catch (error) { setParseError(errorText(error)); }
  }
  function set(key: string, value: Json | undefined) {
    setDoc((current) => {
      const updated = change(current, key, value);
      return updated;
    });
  }
  function switchMode(next: '表单模式' | 'JSON 模式') {
    if (parseError || invalidFields.length) return;
    if (next === 'JSON 模式') {
      try { if (pretty(parseObject(text)) !== pretty(doc)) setText(pretty(doc)); }
      catch { setText(pretty(doc)); }
    }
    setMode(next);
  }
  function markInvalid(key: string, value: boolean) {
    setInvalidFields((fields) => value ? [...new Set([...fields, key])] : fields.filter((field) => field !== key));
  }
  return { id, setId, doc, set, text, updateText, mode, switchMode, parseError, invalidFields, markInvalid, dirty, clearDirty };
}
export type ResourceDraft = ReturnType<typeof useResourceDraft>;
export function DraftMode({ draft }: { draft: ResourceDraft }) {
  return <Space wrap>
    <Segmented value={draft.mode} options={['表单模式', 'JSON 模式']} onChange={draft.switchMode}
      disabled={Boolean(draft.parseError || draft.invalidFields.length)} />
    {draft.dirty && <span className="pill overridden">未保存</span>}
  </Space>;
}
export function DraftErrors({ draft }: { draft: ResourceDraft }) {
  if (draft.parseError) return <Alert type="error" showIcon message="JSON 语法错误 · 右栏显示上一份可解析预览" description={draft.parseError} />;
  if (draft.invalidFields.length) return <Alert type="error" showIcon message="请修复以下 JSON 字段" description={draft.invalidFields.join('、')} />;
  return null;
}
