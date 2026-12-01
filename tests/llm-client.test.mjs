import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALLOWED_BODY_KEYS, assertMessages, buildBody, buildMessages, chat, FIRST_BYTE_TIMEOUT_MS, listModels, MAX_RETRIES, testConnection,
} from '../site/assets/ai/llm-client.js';

const KEY = 'sk-TESTKEY_for_llm_client_00000000000000000';
const settings = { baseUrl: 'https://router.example/v1', model: 'claude-sonnet-5-5', apiKey: KEY };
const enc = new TextEncoder();
const sse = (...events) => new ReadableStream({ start(c) { for (const ev of events) c.enqueue(enc.encode(ev)); c.close(); } });
const delta = (t) => `data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`;
const okStream = (text = 'ответ') => new Response(sse(delta(text), 'data: [DONE]\n\n'), { status: 200 });
const errResp = (status, code, headers = {}) => new Response(JSON.stringify({ error: { code, message: 'm' } }), { status, headers });

/** fetch stub: a queue of responses; records calls. */
function fakeFetch(...responses) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    const r = responses.shift();
    if (r instanceof Error) throw r;
    return typeof r === 'function' ? r() : r;
  };
  fn.calls = calls;
  return fn;
}
const noSleep = () => { const log = []; const fn = async (ms) => { log.push(ms); return true; }; fn.log = log; return fn; };

test('request body strictly by whitelist; one user message; stream_options only with stream', () => {
  const s = buildBody({ model: 'm', content: 'привет', stream: true, maxTokens: 800 });
  assert.deepEqual(Object.keys(s).sort(), ['max_tokens', 'messages', 'model', 'stream', 'stream_options']);
  assert.deepEqual(s.stream_options, { include_usage: true });
  assert.deepEqual(s.messages, [{ role: 'user', content: 'привет' }]);
  const n = buildBody({ model: 'm', content: 'x', stream: false, maxTokens: 64 });
  assert.ok(!('stream_options' in n));
  for (const k of Object.keys(s)) assert.ok(ALLOWED_BODY_KEYS.includes(k));
  for (const bad of ['tools', 'functions', 'response_format', 'stop', 'n', 'logprobs', 'logit_bias', 'temperature', 'top_p', 'seed', 'reasoning_effort']) assert.ok(!(bad in s), bad);
});

test('messages invariant: first and last are user, user only', () => {
  assert.throws(() => buildMessages(''), /Пустой/);
  assert.throws(() => assertMessages([{ role: 'system', content: 'x' }, { role: 'user', content: 'y' }]), /user/);
  assert.throws(() => assertMessages([{ role: 'user', content: 'x' }, { role: 'assistant', content: 'y' }]), /user/);
  assert.throws(() => assertMessages([]), /пуст/);
  assert.doesNotThrow(() => assertMessages([{ role: 'user', content: 'x' }]));
});

test('request: URL without the key, Authorization in the header, credentials omit, no-referrer, no-store', async () => {
  const f = fakeFetch(okStream());
  const r = await chat(settings, 'вопрос', { fetchImpl: f });
  assert.equal(r.text, 'ответ');
  const { url, init } = f.calls[0];
  assert.equal(url, 'https://router.example/v1/chat/completions');
  assert.ok(!url.includes(KEY) && !JSON.stringify(init.body).includes(KEY));
  assert.equal(init.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(init.headers['Content-Type'], 'application/json');
  assert.equal(init.method, 'POST');
  assert.equal(init.credentials, 'omit');
  assert.equal(init.referrerPolicy, 'no-referrer');
  assert.equal(init.cache, 'no-store');
  const body = JSON.parse(init.body);
  assert.equal(body.stream, true);
});

test('non-streaming: choices[0].message.content and usage', async () => {
  const f = fakeFetch(new Response(JSON.stringify({ choices: [{ message: { content: 'готово' } }], usage: { total_tokens: 7 } }), { status: 200 }));
  const r = await chat(settings, 'x', { fetchImpl: f, stream: false, maxTokens: 64 });
  assert.equal(r.text, 'готово');
  assert.equal(r.usage.total_tokens, 7);
  assert.equal(JSON.parse(f.calls[0].init.body).stream, false);
});

test('retries: 502/503 and 429 rate_limit at most 2, with pauses; Retry-After is honored', async () => {
  const sleep = noSleep();
  const statuses = [];
  const f = fakeFetch(errResp(503, 'x'), errResp(502, 'x'), okStream('ок'));
  const r = await chat(settings, 'x', { fetchImpl: f, sleep, onStatus: (s) => statuses.push(s.message) });
  assert.equal(r.text, 'ок');
  assert.equal(f.calls.length, 3);
  assert.deepEqual(sleep.log, [1000, 3000]);
  assert.deepEqual(statuses, ['Повтор через 1 с', 'Повтор через 3 с']);

  const s2 = noSleep();
  const f2 = fakeFetch(errResp(429, 'rate_limit_exceeded', { 'retry-after': '4' }), okStream());
  await chat(settings, 'x', { fetchImpl: f2, sleep: s2 });
  assert.deepEqual(s2.log, [4000]);

  const f3 = fakeFetch(errResp(503, 'x'), errResp(503, 'x'), errResp(503, 'x'), okStream());
  const err = await chat(settings, 'x', { fetchImpl: f3, sleep: noSleep() }).catch((e) => e);
  assert.equal(f3.calls.length, MAX_RETRIES + 1);
  assert.equal(err.status, 503);
});

test('Retry-After > 30 s: no waiting, an error with a hint', async () => {
  const f = fakeFetch(errResp(429, 'rate_limit_exceeded', { 'retry-after': '120' }), okStream());
  const err = await chat(settings, 'x', { fetchImpl: f, sleep: noSleep() }).catch((e) => e);
  assert.equal(f.calls.length, 1);
  assert.match(err.message, /Повторите через 120 с/);
});

test('no retry: 500, 504, 400, 401, 403, insufficient_quota', async () => {
  for (const [status, code] of [[500, 'x'], [504, 'x'], [400, 'bad'], [401, 'x'], [403, 'x'], [429, 'insufficient_quota']]) {
    const f = fakeFetch(errResp(status, code), okStream());
    const err = await chat(settings, 'x', { fetchImpl: f, sleep: noSleep() }).catch((e) => e);
    assert.equal(f.calls.length, 1, `${status} ${code}`);
    assert.equal(err.status, status);
  }
});

test('an error in the middle of a stream is not retried; partial is available', async () => {
  const f = fakeFetch(() => new Response(sse(delta('нач'), `data: ${JSON.stringify({ error: { code: 'rate_limit_exceeded', message: 'x' } })}\n\n`), { status: 200 }), okStream());
  const err = await chat(settings, 'x', { fetchImpl: f, sleep: noSleep() }).catch((e) => e);
  assert.equal(f.calls.length, 1);
  assert.equal(err.partial, 'нач');
  assert.equal(err.kind, 'stream-error');
});

test('network: TypeError -> diagnostics with the host, no retry, key not in the text', async () => {
  const f = fakeFetch(new TypeError('Failed to fetch'), okStream());
  const err = await chat(settings, 'x', { fetchImpl: f }).catch((e) => e);
  assert.equal(f.calls.length, 1);
  assert.match(err.message, /router\.example/);
  assert.ok(!err.message.includes(KEY));
  const rel = await chat({ ...settings, baseUrl: '/llm/v1' }, 'x', { fetchImpl: fakeFetch(new TypeError('x')) }).catch((e) => e);
  assert.match(rel.message, /\/llm\//);
});

test('abort by the user: silent, no error; abort during a retry pause', async () => {
  const ac = new AbortController();
  const f = fakeFetch((init) => { ac.abort(); throw Object.assign(new Error('aborted'), { name: 'AbortError' }); });
  const r = await chat(settings, 'x', { fetchImpl: f, signal: ac.signal });
  assert.equal(r.aborted, true);
  const ac2 = new AbortController();
  const f2 = fakeFetch(errResp(503, 'x'), okStream());
  const r2 = await chat(settings, 'x', { fetchImpl: f2, signal: ac2.signal, sleep: async () => { ac2.abort(); return false; } });
  assert.equal(r2.aborted, true);
  assert.equal(f2.calls.length, 1);
});

test('timeout before the first byte', async () => {
  const fired = [];
  const timers = {
    setTimeout: (fn, ms) => { fired.push({ fn, ms }); return fired.length; },
    clearTimeout: () => {},
  };
  const f = async (url, init) => new Promise((_, reject) => {
    init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    fired.find((t) => t.ms === FIRST_BYTE_TIMEOUT_MS).fn();
  });
  const err = await chat(settings, 'x', { fetchImpl: f, timers }).catch((e) => e);
  assert.equal(err.kind, 'timeout');
  assert.match(err.message, /30 секунд/);
  assert.deepEqual(fired.map((t) => t.ms).sort((a, b) => a - b), [30000, 120000]);
});

test('listModels and testConnection: steps, model access', async () => {
  const models = new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-5-5' }, { id: 'gpt-4o' }] }), { status: 200 });
  assert.deepEqual(await listModels(settings, { fetchImpl: fakeFetch(models) }), ['claude-sonnet-5-5', 'gpt-4o']);
  const steps = [];
  const f = fakeFetch(
    new Response(JSON.stringify({ data: [{ id: 'claude-sonnet-5-5' }] }), { status: 200 }),
    new Response(JSON.stringify({ choices: [{ message: { content: 'Здравствуйте' } }], usage: { total_tokens: 9 } }), { status: 200 }),
  );
  const res = await testConnection(settings, (s) => steps.push(s), { fetchImpl: f });
  assert.equal(res.reply, 'Здравствуйте');
  assert.equal(f.calls[0].init.method, 'GET');
  assert.equal(f.calls[0].url, 'https://router.example/v1/models');
  assert.equal(JSON.parse(f.calls[1].init.body).max_tokens, 64);
  assert.equal(steps.length, 2);
  assert.match(steps[1], /токенов: 9/);
  const f2 = fakeFetch(new Response(JSON.stringify({ data: [{ id: 'other' }] }), { status: 200 }));
  const err = await testConnection(settings, () => {}, { fetchImpl: f2 }).catch((e) => e);
  assert.equal(err.message, 'Нет доступа к модели у этого ключа');
  const e401 = await listModels(settings, { fetchImpl: fakeFetch(errResp(401, 'x')) }).catch((e) => e);
  assert.equal(e401.message, 'Ключ не принят');
});
