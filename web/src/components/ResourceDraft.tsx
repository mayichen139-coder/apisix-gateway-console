import { useState } from 'react';
import type { Json, JsonObject } from '../types';
import { change, errorText, parseObject, pretty } from '../utils/json';
import { useDirty } from '../context';

export function useResourceDraft(initial: JsonObject, initialId: string, trackChanges = true) {
  const [focusPlugin, setFocusPlugin] = useState<{ name: string }>();
  const [id, setId] = useState(initialId);
  const [doc, setDoc] = useState(initial);
  const [source, setSource] = useState(() => ({ doc: initial, text: pretty(initial) }));
  const text = source.doc === doc ? source.text : pretty(doc);
  const [parseError, setParseError] = useState('');
  const [invalidFields, setInvalidFields] = useState<string[]>([]);
  const dirty = pretty(doc) !== pretty(initial) || id !== initialId || Boolean(parseError || invalidFields.length);
  const clearDirty = useDirty(trackChanges && dirty);
  function reset(value = initial, target = initialId) {
    setFocusPlugin(undefined);
    setId(target);
    setDoc(value);
    setSource({ doc: value, text: pretty(value) });
    setParseError('');
    setInvalidFields([]);
    clearDirty();
  }
  function updateText(next: string) {
    try {
      const parsed = parseObject(next);
      setDoc(parsed);
      setSource({ doc: parsed, text: next });
      setParseError('');
    } catch (error) {
      setSource({ doc, text: next });
      setParseError(errorText(error));
    }
  }
  function set(key: string, value: Json | undefined) {
    if (!parseError) setDoc(current => change(current, key, value));
  }
  function markInvalid(key: string, value: boolean) {
    setInvalidFields((fields) => value ? [...new Set([...fields, key])] : fields.filter((field) => field !== key));
  }
  return { reset, focusPlugin, setFocusPlugin, id, setId, doc, set, text, updateText, parseError, invalidFields, markInvalid, dirty, clearDirty };
}
export type ResourceDraft = ReturnType<typeof useResourceDraft>;
