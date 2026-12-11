/** Read JSON event streams without assuming network chunks align with events. */
export async function readSse(
  response: Response,
  onEvent: (name: string, data: any) => void,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (!response.ok) {
    let detail = `Request failed (${response.status})`;
    try {
      const body = await response.json();
      if (typeof body.detail === 'string') detail = body.detail;
    } catch { /* Preserve the HTTP status for non-JSON errors. */ }
    throw new Error(detail);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Streaming unavailable');
  const decoder = new TextDecoder();
  let line = '', event = '', data: string[] = [], skipLf = false;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', abort, { once: true });

  function consume(text: string) {
    for (const char of text) {
      if (skipLf && char === '\n') { skipLf = false; continue; }
      skipLf = false;
      if (char !== '\n' && char !== '\r') { line += char; continue; }
      skipLf = char === '\r';
      if (!line) {
        if (data.length) onEvent(event || 'message', JSON.parse(data.join('\n')));
        event = ''; data = [];
      } else if (!line.startsWith(':')) {
        const colon = line.indexOf(':');
        const field = colon < 0 ? line : line.slice(0, colon);
        const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
        if (field === 'event') event = value;
        if (field === 'data') data.push(value);
      }
      line = '';
    }
  }

  try {
    while (true) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      consume(decoder.decode(value, { stream: !done }));
      if (done) break;
    }
    // A final event without its blank-line delimiter is incomplete.
  } finally {
    signal?.removeEventListener('abort', abort);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
