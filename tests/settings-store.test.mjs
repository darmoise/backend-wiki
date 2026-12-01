import test from 'node:test';
import assert from 'node:assert/strict';
import util from 'node:util';
import {
  createSettingsStore, DEFAULTS, maskKey, MEMORY_NOTICE, providerHost, SettingsError, STORAGE_KEYS, validateBaseUrl,
} from '../site/assets/ai/settings-store.js';

const KEY = 'sk-TESTKEY0123456789abcdefghijklmnopqrstuvwxyzABCD'; // fake key
const KEY2 = 'sk-TESTKEY_SECOND_999999999999999999999999999999ZZ';

class MemStorage {
  constructor() { this.m = new Map(); }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
  dump() { return JSON.stringify([...this.m.entries()]); }
}
const mk = () => { const local = new MemStorage(); const session = new MemStorage(); return { local, session, store: createSettingsStore({ local, session }) }; };

test('defaults without saved data', () => {
  const { store } = mk();
  const s = store.load();
  assert.equal(s.baseUrl, '/llm/v1');
  assert.equal(s.model, 'claude-sonnet-5-5');
  assert.equal(s.maxSections, 5);
  assert.equal(s.preview, true);
  assert.equal(s.hasKey, false);
  assert.equal(store.isConfigured(), false);
});

test('the key lives in one storage only; settings are a separate JSON in localStorage without the key', () => {
  const { store, local, session } = mk();
  store.save({ apiKey: KEY, model: 'claude-haiku-5-5' });
  assert.equal(local.getItem(STORAGE_KEYS.key), KEY);
  assert.equal(session.getItem(STORAGE_KEYS.key), null);
  assert.ok(!local.getItem(STORAGE_KEYS.settings).includes('sk-TESTKEY'));
  assert.equal(JSON.parse(local.getItem(STORAGE_KEYS.settings)).model, 'claude-haiku-5-5');
  assert.equal(store.hasKey(), true);
  assert.equal(store.isConfigured(), true);
});

test('the key is moved when the storage changes (no re-entry) and back', () => {
  const { store, local, session } = mk();
  store.save({ apiKey: KEY });
  store.save({ sessionOnly: true });
  assert.equal(session.getItem(STORAGE_KEYS.key), KEY);
  assert.equal(local.getItem(STORAGE_KEYS.key), null);
  assert.equal(store.load().apiKey, KEY);
  store.save({ sessionOnly: false });
  assert.equal(local.getItem(STORAGE_KEYS.key), KEY);
  assert.equal(session.getItem(STORAGE_KEYS.key), null);
});

test('a new key replaces the old one and is not duplicated in the other storage', () => {
  const { store, local, session } = mk();
  store.save({ apiKey: KEY });
  store.save({ apiKey: KEY2, sessionOnly: true });
  assert.equal(session.getItem(STORAGE_KEYS.key), KEY2);
  assert.ok(!local.dump().includes(KEY) && !local.dump().includes(KEY2));
});

test('clear erases everything from both storages, including consent', () => {
  const { store, local, session } = mk();
  store.save({ apiKey: KEY });
  store.setConsent('api.example');
  session.setItem(STORAGE_KEYS.key, KEY2);
  store.clear();
  assert.equal(local.m.size, 0);
  assert.equal(session.m.size, 0);
  assert.equal(store.hasKey(), false);
  assert.equal(store.hasConsent('api.example'), false);
});

test('the mask and toJSON/spread/inspect do not reveal the key', () => {
  const { store } = mk();
  const s = store.save({ apiKey: KEY });
  assert.equal(maskKey(KEY), `sk-…••••${KEY.slice(-4)}`);
  assert.equal(store.getKeyMask(), maskKey(KEY));
  for (const dump of [JSON.stringify(s), JSON.stringify({ ...s }), util.inspect(s), String(Object.keys(s)), JSON.stringify(s.toJSON())]) {
    assert.ok(!dump.includes(KEY), dump);
    assert.ok(!dump.includes('TESTKEY0123456789'), dump);
  }
  assert.equal(s.apiKey, KEY, 'available to the API client');
  assert.equal(maskKey(''), '');
  assert.equal(maskKey('abcdefgh1234'), 'abc…••••1234');
  assert.equal(maskKey('ab_sk_' + 'x'.repeat(40) + 'WXYZ'), 'ab_sk_…••••WXYZ');
});

test('validation: Base URL, model, key, number of sections', () => {
  const ok = (u) => validateBaseUrl(u);
  assert.equal(ok('/llm/v1/').value, '/llm/v1');
  assert.equal(ok('https://router.example.com/v1/').value, 'https://router.example.com/v1');
  assert.equal(ok('http://localhost:8080/v1').value, 'http://localhost:8080/v1');
  for (const bad of ['http://evil.example/v1', 'https://user:pass@x.example/v1', 'https://x.example/v1?a=1', 'https://x.example/v1#h', '//x.example/v1', 'ftp://x', '', 'relative', '/a b']) {
    assert.equal(ok(bad).ok, false, bad);
  }
  const { store } = mk();
  assert.throws(() => store.save({ model: '' }), SettingsError);
  assert.throws(() => store.save({ model: 'x'.repeat(101) }), /100/);
  assert.throws(() => store.save({ apiKey: 'has space' }), /пробел/);
  assert.throws(() => store.save({ maxSections: 9 }), /1 до 8/);
  assert.throws(() => store.save({ maxSections: 0 }), SettingsError);
  assert.equal(store.save({ maxSections: 8 }).maxSections, 8);
  assert.equal(store.save({ apiKey: `  ${KEY}\n` }).apiKey, KEY, 'trim');
});

test('invalid saved JSON does not break loading', () => {
  const { store, local } = mk();
  local.setItem(STORAGE_KEYS.settings, '{oops');
  assert.deepEqual({ ...store.load() }.baseUrl, DEFAULTS.baseUrl);
  local.setItem(STORAGE_KEYS.settings, JSON.stringify({ baseUrl: 'javascript:alert(1)', model: 5, maxSections: 99 }));
  const s = store.load();
  assert.equal(s.baseUrl, DEFAULTS.baseUrl);
  assert.equal(s.model, DEFAULTS.model);
  assert.equal(s.maxSections, DEFAULTS.maxSections);
});

test('unavailable storage: work in memory and report it', () => {
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } };
  const store = createSettingsStore({ local: broken, session: broken });
  store.save({ apiKey: KEY, model: 'gpt-4o' });
  assert.equal(store.memoryOnly, true);
  assert.equal(store.notice, MEMORY_NOTICE);
  assert.equal(store.load().apiKey, KEY);
  assert.equal(store.load().model, 'gpt-4o');
  store.clear();
  assert.equal(store.hasKey(), false);
  const none = createSettingsStore({});
  none.save({ apiKey: KEY });
  assert.equal(none.hasKey(), true);
  assert.equal(none.memoryOnly, true);
});

test('consent is bound to the host; provider for the text', () => {
  const { store } = mk();
  assert.equal(store.hasConsent('router.example.com'), false);
  store.setConsent('router.example.com');
  assert.equal(store.hasConsent('router.example.com'), true);
  assert.equal(store.hasConsent('other.example'), false);
  assert.equal(providerHost('https://router.example.com/v1'), 'router.example.com');
  assert.match(providerHost('/llm/v1', 'wiki.example.com'), /wiki\.example\.com/);
});
