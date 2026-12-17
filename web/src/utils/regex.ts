export type RegexResult = { matched: boolean; output: string; error?: string };
export function runRegex(pattern: string, input: string, replacement?: string, flags?: string): Promise<RegexResult> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL('./regex.worker.ts', import.meta.url), { type: 'module' });
    function finish(result: RegexResult) {
      worker.terminate();
      clearTimeout(timeout);
      resolve(result);
    }
    const timeout = setTimeout(() => finish({ matched: false, output: input, error: '正则执行超时' }), 350);
    worker.onmessage = (event: MessageEvent<Partial<RegexResult>>) => finish({ matched: false, output: input, ...event.data });
    worker.onerror = () => finish({ matched: false, output: input, error: '正则执行失败' });
    worker.postMessage({ pattern, input, flags, replacement });
  });
}
