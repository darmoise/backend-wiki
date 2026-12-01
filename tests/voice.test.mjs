import test from 'node:test';
import assert from 'node:assert/strict';
import { checkSupport, createVoice, errorMessage, normalizeLang, VOICE_MESSAGES } from '../site/assets/search/voice.js';

/** Fake SpeechRecognition; the last instance is in FakeRec.last. */
class FakeRec {
  constructor() { FakeRec.last = this; }
  start() { this.started = true; queueMicrotask(() => this.onstart?.()); }
  stop() { this.stopped = true; }
  emit(results, resultIndex = 0) { this.onresult?.({ resultIndex, results }); }
}
const alt = (...texts) => Object.assign(texts.map((transcript) => ({ transcript })), { isFinal: true });
const interim = (text) => Object.assign([{ transcript: text }], { isFinal: false });

function harness(extra = {}) {
  const log = { states: [], interim: [], results: [], errors: [] };
  const v = createVoice({
    ctor: FakeRec,
    isSecureContext: true,
    onState: (s) => log.states.push(s),
    onInterim: (t) => log.interim.push(t),
    onResult: (r) => log.results.push(r),
    onError: (m, c) => log.errors.push([m, c]),
    ...extra,
  });
  return { v, log };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test('three hypotheses: the first is the query, the 2nd and 3rd are alternatives; recognition settings', async () => {
  const { v, log } = harness();
  assert.ok(v.start('en-US'));
  await tick();
  const rec = FakeRec.last;
  assert.equal(rec.lang, 'en-US');
  assert.equal(rec.maxAlternatives, 3);
  assert.equal(rec.interimResults, true);
  assert.equal(rec.continuous, false);
  rec.emit([interim('пост')]);
  rec.emit([alt('постгрес', 'пост грес', 'постгре', 'лишняя четвёртая')]);
  rec.onend();
  assert.deepEqual(log.interim, ['пост']);
  assert.deepEqual(log.results, [{ query: 'постгрес', alternatives: ['пост грес', 'постгре'] }]);
  assert.deepEqual(log.states, ['listening', 'processing', 'idle']);
});

test('a repeated press stops the recording', async () => {
  const { v, log } = harness();
  v.toggle('ru-RU');
  await tick();
  assert.equal(v.state, 'listening');
  v.toggle('ru-RU');
  assert.ok(FakeRec.last.stopped);
  assert.equal(v.state, 'processing');
  FakeRec.last.onend();
  assert.equal(v.state, 'idle');
  assert.deepEqual(log.results, [], 'without a final result the query is not sent');
});

test('error codes -> clear messages; aborted is silent', async () => {
  const cases = {
    'not-allowed': /Доступ к микрофону запрещён/,
    'service-not-allowed': /Доступ к микрофону запрещён/,
    'no-speech': /Речь не распознана/,
    'audio-capture': /Микрофон не найден/,
    network: /Нет связи с сервисом распознавания/,
    'language-not-supported': /Не удалось распознать речь/,
  };
  for (const [code, re] of Object.entries(cases)) {
    const { v, log } = harness();
    v.start('ru-RU');
    await tick();
    FakeRec.last.onerror({ error: code });
    FakeRec.last.onend();
    assert.match(log.errors[0][0], re, code);
    assert.deepEqual(log.results, []);
    assert.equal(v.state, 'idle');
  }
  const { v, log } = harness();
  v.start('ru-RU');
  await tick();
  FakeRec.last.onerror({ error: 'aborted' });
  FakeRec.last.onend();
  assert.deepEqual(log.errors, []);
  assert.equal(errorMessage('aborted'), null);
});

test('unsupported browser and insecure context', () => {
  const a = createVoice({ ctor: undefined, isSecureContext: true });
  assert.equal(a.support.supported, false);
  assert.equal(a.support.message, VOICE_MESSAGES.unsupported);
  assert.equal(a.start('ru-RU'), false);
  const b = createVoice({ ctor: FakeRec, isSecureContext: false });
  assert.equal(b.support.reason, 'insecure');
  assert.match(b.support.message, /HTTPS/);
  assert.equal(b.start('ru-RU'), false);
  assert.equal(checkSupport({ ctor: FakeRec, isSecureContext: true }).supported, true);
});

test('a start error (an exception in the constructor) does not break the state', () => {
  class Boom { constructor() { throw new Error('x'); } }
  const { v, log } = harness({ ctor: Boom });
  assert.equal(v.start('ru-RU'), false);
  assert.equal(v.state, 'idle');
  assert.equal(log.errors.length, 1);
});

test('language: only ru-RU and en-US', () => {
  assert.equal(normalizeLang('en-US'), 'en-US');
  assert.equal(normalizeLang('de-DE'), 'ru-RU');
  assert.equal(normalizeLang(undefined), 'ru-RU');
});

test('a simultaneous second start is ignored', async () => {
  const { v } = harness();
  assert.ok(v.start('ru-RU'));
  assert.equal(v.start('ru-RU'), false);
  await tick();
});
