interface RegexJob { pattern: string; input: string; flags?: string; replacement?: string }
self.onmessage = (event: MessageEvent<RegexJob>) => {
  try {
    const { pattern, input, flags, replacement } = event.data;
    const regex = new RegExp(pattern, flags);
    const matched = regex.test(input);
    regex.lastIndex = 0;
    self.postMessage({ matched, output: matched && replacement !== undefined ? input.replace(regex, replacement.replace(/\$\{(\d+)\}/g, '$$$1')) : input });
  } catch (cause) { self.postMessage({ error: cause instanceof Error ? cause.message : String(cause) }); }
};
