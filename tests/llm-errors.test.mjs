import test from 'node:test';
import assert from 'node:assert/strict';
import { httpError, LlmError, networkError, parseErrorBody, parseRetryAfter, redact, streamErrorChunk } from '../site/assets/ai/llm-errors.js';

const KEY = 'sk-TESTKEY_for_llm_errors_0000000000000000';
const body = (code, extra = {}) => JSON.stringify({ error: { code, message: `m ${KEY}`, type: 't', ...extra } });

test('redact: key, Bearer, key prefixes; "disk-space" is left alone', () => {
  assert.equal(redact(`ошибка ${KEY} конец`, KEY), 'ошибка [скрыто] конец');
  assert.equal(redact('Authorization: Bearer abc.def-123', ''), 'Authorization: [скрыто]');
  assert.equal(redact('bearer XYZ', ''), '[скрыто]');
  assert.equal(redact('ab_sk_AAAAbbbb_1234', ''), '[скрыто]');
  assert.equal(redact('sk-abcdefghijklmnopqrstu', ''), '[скрыто]');
  assert.equal(redact('disk-space low, task-force sk-short', ''), 'disk-space low, task-force sk-short');
  assert.equal(redact(null), '');
});

test('parseErrorBody: JSON, string, non-JSON (HTML from a proxy)', () => {
  assert.deepEqual(parseErrorBody(body('x', { param: 'p' })), { code: 'x', message: `m ${KEY}`, type: 't', param: 'p' });
  assert.equal(parseErrorBody('{"error":"плохо"}').message, 'плохо');
  assert.equal(parseErrorBody('<html>502 Bad Gateway</html>'), null);
  assert.equal(parseErrorBody('{"foo":1}'), null);
});

const e = (status, code, extra) => httpError({ status, bodyText: code === undefined ? '<html>x</html>' : body(code, extra), key: KEY, retryAfter: extra?.ra ?? null });

test('message table by status and code', () => {
  assert.match(e(400, 'unsupported_parameter', { param: 'tools' }).message, /параметр \(tools\).*ошибка приложения/);
  assert.match(e(400, 'context_length_exceeded').message, /уменьшите число секций/);
  assert.match(e(400, 'other').message, /^m \[скрыто\]$/);
  assert.equal(e(401, 'x').message, 'Ключ не принят');
  assert.match(e(403, 'x').message, /Origin не разрешён сервером/);
  assert.match(e(404, 'x').message, /Модель\/путь не найден/);
  assert.match(e(405).message, /Метод не поддерживается/);
  assert.match(e(429, 'insufficient_quota').message, /Недостаточно средств\/квоты/);
  assert.match(e(500).message, /Ошибка сервиса \(500\)/);
  assert.match(e(504).message, /504/);
  assert.match(e(418).message, /418/);
  assert.match(e(502).message, /502/);
});

test('retryable: only 429 (not quota), 502, 503', () => {
  assert.equal(e(429, 'rate_limit_exceeded').retryable, true);
  assert.equal(e(429, 'insufficient_quota').retryable, false);
  assert.equal(e(429).retryable, true, '429 without a body (nginx limit_req)');
  assert.equal(e(429, 'something_else').retryable, false, 'an unknown code is not retried');
  assert.equal(e(502).retryable, true);
  assert.equal(e(503).retryable, true);
  for (const s of [400, 401, 403, 404, 500, 504]) assert.equal(e(s, 'x').retryable, false, String(s));
  assert.equal(e(429, 'rate_limit_exceeded', { ra: '7' }).retryAfterSec, 7);
});

test('Retry-After: seconds and date', () => {
  assert.equal(parseRetryAfter('5'), 5);
  assert.equal(parseRetryAfter('1.2'), 2);
  assert.equal(parseRetryAfter(null), null);
  assert.equal(parseRetryAfter('мусор'), null);
  const now = Date.parse('2026-01-01T00:00:00Z');
  assert.equal(parseRetryAfter('Thu, 01 Jan 2026 00:00:10 GMT', now), 10);
});

test('the key does not appear in any message', () => {
  const all = [];
  for (const s of [400, 401, 403, 404, 405, 429, 500, 502, 503, 504, 418]) for (const code of ['unsupported_parameter', 'context_length_exceeded', 'insufficient_quota', 'rate_limit_exceeded', 'z']) {
    const err = e(s, code, { param: KEY });
    all.push(err.message, err.userMessage);
  }
  all.push(networkError('router.example.com').message, streamErrorChunk({ code: 'z', message: `bad ${KEY}` }, { key: KEY }).message);
  for (const m of all) assert.ok(!m.includes(KEY), m);
});

test('network error: CORS / connect-src diagnostics', () => {
  const err = networkError('router.example.com');
  assert.ok(err instanceof LlmError);
  assert.match(err.message, /Не удалось связаться с router\.example\.com/);
  assert.match(err.message, /CORS/);
  assert.match(err.message, /connect-src/);
  assert.match(err.message, /README → Diagnostics/);
  assert.doesNotMatch(err.message, /роутер|режим/);
});

test('error in the middle of a stream: by code; no automatic retry', () => {
  const q = streamErrorChunk({ code: 'insufficient_quota', message: 'x' }, { partial: 'abc' });
  assert.match(q.message, /Недостаточно средств/);
  assert.equal(q.partial, 'abc');
  const r = streamErrorChunk({ code: 'rate_limit_exceeded' });
  assert.equal(r.retryable, false);
  assert.match(streamErrorChunk({ message: 'что-то' }).message, /что-то/);
});
