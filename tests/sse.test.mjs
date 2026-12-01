import test from 'node:test';
import assert from 'node:assert/strict';
import { eventData, readChatStream } from '../site/assets/ai/sse.js';
import { LlmError } from '../site/assets/ai/llm-errors.js';

const enc = new TextEncoder();
function streamOf(chunks) {
  let i = 0;
  return new ReadableStream({
    pull(controller) {
      if (i < chunks.length) controller.enqueue(typeof chunks[i] === 'string' ? enc.encode(chunks[i++]) : chunks[i++]);
      else controller.close();
    },
  });
}
const delta = (t) => `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`;

test('basic stream, [DONE], onText', async () => {
  const got = [];
  const r = await readChatStream(streamOf([delta('При'), delta('вет'), 'data: [DONE]\n\n']), { onText: (t) => got.push(t) });
  assert.equal(r.text, 'Привет');
  assert.deepEqual(got, ['При', 'вет']);
  assert.equal(r.aborted, false);
});

test('a chunk splits multibyte UTF-8 in the middle', async () => {
  const bytes = enc.encode(delta('Привет, мир ✓'));
  const cut = 31; // inside a Cyrillic letter
  const r = await readChatStream(streamOf([bytes.slice(0, cut), bytes.slice(cut), 'data: [DONE]\n\n']));
  assert.equal(r.text, 'Привет, мир ✓');
});

test('delimiters \\r\\n\\r\\n and \\r\\r, a \\r|\\n boundary between chunks', async () => {
  const j = (t) => JSON.stringify({ choices: [{ delta: { content: t } }] });
  const crlf = await readChatStream(streamOf([`data: ${j('a')}\r\n\r\ndata: ${j('b')}\r\n\r\ndata: [DONE]\r\n\r\n`]));
  assert.equal(crlf.text, 'ab');
  const cr = await readChatStream(streamOf([`data: ${j('a')}\r\rdata: ${j('b')}\r\rdata: [DONE]\r\r`]));
  assert.equal(cr.text, 'ab');
  const split = await readChatStream(streamOf([`data: ${j('a')}\r`, `\n\r`, `\ndata: ${j('b')}\n\ndata: [DONE]\n\n`]));
  assert.equal(split.text, 'ab');
});

test('data: without a space, comments, multi-line data, foreign fields', async () => {
  assert.equal(eventData(': keep-alive\nevent: x\ndata:{"a":1}'), '{"a":1}');
  assert.equal(eventData('data: line1\ndata: line2'), 'line1\nline2');
  assert.equal(eventData(': only comment'), null);
  const r = await readChatStream(streamOf([': ping\n\n', `data:${JSON.stringify({ choices: [{ delta: { content: 'x' } }] })}\n\n`, 'data:[DONE]\n\n']));
  assert.equal(r.text, 'x');
});

test('a usage chunk with choices: [] is kept and does not break parsing', async () => {
  const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
  const r = await readChatStream(streamOf([delta('ok'), `data: ${JSON.stringify({ choices: [], usage })}\n\n`, 'data: [DONE]\n\n']));
  assert.deepEqual(r.usage, usage);
  assert.equal(r.text, 'ok');
});

test('error in the middle of a stream: typed, partial kept, key hidden', async () => {
  const err = await readChatStream(
    streamOf([delta('част'), `data: ${JSON.stringify({ error: { code: 'rate_limit_exceeded', message: 'slow down key=SECRETKEY99' } })}\n\n`]),
    { key: 'SECRETKEY99' },
  ).catch((e) => e);
  assert.ok(err instanceof LlmError);
  assert.equal(err.kind, 'stream-error');
  assert.equal(err.partial, 'част');
  assert.ok(!err.message.includes('SECRETKEY99'));
  assert.equal(err.retryable, false, 'automatic retry is forbidden for a stream that has started');
});

test('cut-off without [DONE]: a truncated-stream error with partial', async () => {
  const err = await readChatStream(streamOf([delta('abc')])).catch((e) => e);
  assert.equal(err.message, 'Поток оборван');
  assert.equal(err.kind, 'truncated');
  assert.equal(err.partial, 'abc');
  const err2 = await readChatStream(streamOf([delta('abc').trimEnd()])).catch((e) => e);
  assert.equal(err2.partial, 'abc', 'the last event without a trailing blank line is processed');
});

test('invalid JSON: skipped with a counter, more than 3 in a row is an error', async () => {
  const r = await readChatStream(streamOf(['data: {oops\n\n', delta('ok'), 'data: {bad\n\n', 'data: [DONE]\n\n']));
  assert.equal(r.text, 'ok');
  assert.equal(r.skipped, 2);
  const err = await readChatStream(streamOf(['data: {1\n\n', 'data: {2\n\n', 'data: {3\n\n', 'data: {4\n\n', 'data: [DONE]\n\n'])).catch((e) => e);
  assert.equal(err.kind, 'bad-stream');
  const ok3 = await readChatStream(streamOf(['data: {1\n\n', 'data: {2\n\n', 'data: {3\n\n', delta('x'), 'data: [DONE]\n\n']));
  assert.equal(ok3.skipped, 3);
});

test('AbortSignal: silent stop with the received text', async () => {
  const ac = new AbortController();
  let n = 0;
  const stream = new ReadableStream({
    async pull(controller) {
      n += 1;
      if (n === 1) controller.enqueue(enc.encode(delta('до')));
      else await new Promise((res) => setTimeout(res, 50));
      if (n === 2) ac.abort();
      if (n > 3) controller.close();
    },
    cancel() {},
  });
  const r = await readChatStream(stream, { signal: ac.signal });
  assert.equal(r.aborted, true);
  assert.equal(r.text, 'до');
});

test('finish_reason is preserved', async () => {
  const r = await readChatStream(streamOf([`data: ${JSON.stringify({ choices: [{ delta: { content: 'a' }, finish_reason: 'length' }] })}\n\n`, 'data: [DONE]\n\n']));
  assert.equal(r.finishReason, 'length');
});
