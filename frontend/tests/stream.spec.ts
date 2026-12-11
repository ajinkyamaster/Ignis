import { test, expect } from '@playwright/test';
import { readSse } from '../lib/stream';

function response(text: string, chunkSize = 1) {
  const bytes = new TextEncoder().encode(text);
  return new Response(new ReadableStream({ start(controller) {
    for (let i = 0; i < bytes.length; i += chunkSize) controller.enqueue(bytes.slice(i, i + chunkSize));
    controller.close();
  } }));
}

for (const ending of ['\n', '\r\n', '\r']) {
  test(`parses split UTF-8, comments and multiline JSON with ${JSON.stringify(ending)}`, async () => {
    const events: unknown[] = [];
    const input = [':heartbeat', 'event:complete', 'data: {', 'data: "title":"café ✳"}', '', '',
      'event: next', 'data: {"ok":true}', '', ''].join(ending);
    await readSse(response(input), (name, data) => events.push([name, data]));
    expect(events).toEqual([['complete', { title: 'café ✳' }], ['next', { ok: true }]]);
  });
}

test('does not treat an unterminated final event as a successful response', async () => {
  const events: unknown[] = [];
  await readSse(response('event: complete\ndata: {"ok":true}\n'), (...event) => events.push(event));
  expect(events).toEqual([]);
});

test('rejects malformed JSON and releases the response reader', async () => {
  const input = response('event: complete\ndata: {broken}\n\n');
  await expect(readSse(input, () => {})).rejects.toThrow();
  expect(input.body?.locked).toBe(false);
});

test('aborting a pending read releases the stream without another event', async () => {
  let cancelled = false;
  const input = new Response(new ReadableStream({ cancel() { cancelled = true; } }));
  const controller = new AbortController();
  const reading = readSse(input, () => { throw new Error('Unexpected event'); }, controller.signal);
  controller.abort();
  await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
  expect(cancelled).toBe(true);
  expect(input.body?.locked).toBe(false);
});

test('surfaces provider HTTP detail and a useful non-JSON HTTP failure', async () => {
  await expect(readSse(Response.json({ detail: 'Quota exhausted' }, { status: 429 }), () => {})).rejects.toThrow('Quota exhausted');
  await expect(readSse(new Response('upstream unavailable', { status: 502 }), () => {})).rejects.toThrow('502');
});
