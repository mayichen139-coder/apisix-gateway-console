import Editor, { loader } from '@monaco-editor/react';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import 'monaco-editor/esm/vs/language/json/monaco.contribution';
import 'monaco-editor/esm/vs/editor/contrib/find/browser/findController';
import 'monaco-editor/esm/vs/editor/contrib/suggest/browser/suggestController';
import 'monaco-editor/esm/vs/editor/contrib/format/browser/formatActions';
import 'monaco-editor/esm/vs/editor/contrib/folding/browser/folding';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import JsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import { useId } from 'react';
import type { JsonObject } from '../types';

const workerHost = globalThis as typeof globalThis & { MonacoEnvironment?: monaco.Environment };
workerHost.MonacoEnvironment = {
  getWorker: (_id: string, label: string) => label === 'json' ? new JsonWorker() : new EditorWorker(),
};
loader.config({ monaco });

export interface MonacoProps {
  value: string; onChange?: (value: string) => void; dark?: boolean; height?: number | string;
  schema?: JsonObject; label?: string;
}
const schemas = new Map<string, JsonObject>();
export default function MonacoJson({ value, onChange, dark, height = 440, schema, label = 'JSON 配置' }: MonacoProps) {
  const id = useId().replace(/[^a-z0-9]/gi, '');
  const path = 'file:///console/' + id + '.json';
  return <div className="monaco-frame"><Editor path={path} height={height} language="json" theme={dark ? 'vs-dark' : 'vs'}
    value={value} onChange={(next) => onChange?.(next ?? '')}
    beforeMount={() => {
      if (schema) schemas.set(path, schema);
      monaco.languages.json.jsonDefaults.setDiagnosticsOptions({
        validate: true, enableSchemaRequest: false,
        schemas: [...schemas].map(([key, definition]) => ({ uri: key + '-schema', fileMatch: [key], schema: definition })),
      });
    }}
    onMount={(editor) => {
      editor.onDidDispose(() => {
        if (!schemas.delete(path)) return;
        monaco.languages.json.jsonDefaults.setDiagnosticsOptions({
          validate: true, enableSchemaRequest: false,
          schemas: [...schemas].map(([key, definition]) => ({ uri: key + '-schema', fileMatch: [key], schema: definition })),
        });
      });
    }}
    options={{ readOnly: !onChange, automaticLayout: true, minimap: { enabled: false }, scrollBeyondLastLine: false,
      ariaLabel: label, tabSize: 2, fontSize: 13, fontFamily: 'JetBrains Mono, Menlo, Consolas, monospace', wordWrap: 'on', padding: { top: 12 } }} /></div>;
}
