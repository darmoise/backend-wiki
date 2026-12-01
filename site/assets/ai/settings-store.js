// AI settings store. The API key lives in exactly ONE chosen storage (local or session), under a separate key bw.ai.key,
// and never enters the settings JSON or toJSON. Storages are injected: {local, session} (Storage-like objects).

export const STORAGE_KEYS = { settings: 'bw.ai.settings', key: 'bw.ai.key', consent: 'bw.ai.consent' };

export const DEFAULTS = Object.freeze({
  baseUrl: '/llm/v1',
  model: 'claude-sonnet-5-5',
  maxSections: 5,
  preview: true,
  sessionOnly: false,
});

export const KNOWN_MODELS = ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', 'gpt-4o', 'gpt-4o-mini'];
export const MEMORY_NOTICE = 'Настройки сохраняются только до перезагрузки страницы (хранилище браузера недоступно).';

/** Key mask: a prefix like "abc_sk_" + …•••• + the last 4 characters. The full key cannot be recovered. */
export function maskKey(key) {
  if (!key) return '';
  const prefix = /^[A-Za-z0-9]{2,6}_[A-Za-z]{1,4}_/.exec(key)?.[0] ?? key.slice(0, 3);
  return `${prefix}…••••${key.slice(-4)}`;
}

/** Base URL: https://…, relative /…, or http://localhost. No user:pass@, query or hash; the trailing / is removed. */
export function validateBaseUrl(input) {
  const raw = String(input ?? '').trim();
  if (!raw) return { ok: false, error: 'Укажите Base URL' };
  if (/[?#]/.test(raw)) return { ok: false, error: 'В Base URL не должно быть ? и #' };
  let value = raw.replace(/\/+$/, '');
  if (value.startsWith('/')) {
    if (value.startsWith('//')) return { ok: false, error: 'Base URL вида //host не поддерживается' };
    if (!/^\/[\w\-./]*$/.test(value)) return { ok: false, error: 'Некорректный относительный Base URL' };
    return { ok: true, value };
  }
  let url;
  try { url = new URL(value); } catch { return { ok: false, error: 'Base URL должен начинаться с https:// или /' }; }
  if (url.username || url.password || /^[a-z]+:\/\/[^/]*@/i.test(value)) return { ok: false, error: 'В Base URL нельзя указывать логин и пароль' };
  const local = url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
  if (url.protocol !== 'https:' && !local) return { ok: false, error: 'Допустимы https://, относительный /… или http://localhost' };
  value = `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  return { ok: true, value };
}

export function validateModel(input) {
  const v = String(input ?? '').trim();
  if (!v) return { ok: false, error: 'Укажите модель' };
  if (v.length > 100) return { ok: false, error: 'Название модели длиннее 100 символов' };
  return { ok: true, value: v };
}

export function validateKey(input) {
  const v = String(input ?? '').trim();
  if (!v) return { ok: false, error: 'Ключ пуст' };
  if (/\s/.test(v)) return { ok: false, error: 'В ключе не должно быть пробелов и переводов строк' };
  return { ok: true, value: v };
}

export function validateMaxSections(input) {
  const n = Number(input);
  if (!Number.isInteger(n) || n < 1 || n > 8) return { ok: false, error: 'Число секций: от 1 до 8' };
  return { ok: true, value: n };
}

export class SettingsError extends Error {
  constructor(errors) {
    super(Object.values(errors).join('; '));
    this.name = 'SettingsError';
    this.errors = errors;
  }
}

/** Settings object: the key is available as apiKey but is not enumerable and does not leak into JSON/spread/inspect. */
function makeSettings(base, key) {
  const s = { ...base, hasKey: Boolean(key), keyMask: maskKey(key) };
  Object.defineProperty(s, 'apiKey', { value: key ?? '', enumerable: false });
  Object.defineProperty(s, 'toJSON', { value: () => ({ ...s }), enumerable: false });
  return s;
}

/** Storage wrapper: exceptions (private mode, quota) -> fall back to page memory. */
function safe(storage, memory, flags) {
  return {
    get(k) {
      try { if (storage) { const v = storage.getItem(k); if (v !== null && v !== undefined) return v; } } catch { flags.memoryOnly = true; }
      return memory.has(k) ? memory.get(k) : null;
    },
    set(k, v) {
      try { if (!storage) throw new Error('no storage'); storage.setItem(k, v); memory.delete(k); } catch { flags.memoryOnly = true; memory.set(k, v); }
    },
    remove(k) {
      memory.delete(k);
      try { storage?.removeItem(k); } catch { /* unavailable */ }
    },
  };
}

/** @param {{local?:Storage, session?:Storage}} storages */
export function createSettingsStore({ local, session } = {}) {
  const flags = { memoryOnly: false };
  const L = safe(local, new Map(), flags);
  const S = safe(session, new Map(), flags);
  const keyStore = (sessionOnly) => (sessionOnly ? S : L);

  function readBase() {
    let parsed = {};
    try { parsed = JSON.parse(L.get(STORAGE_KEYS.settings) ?? '{}') || {}; } catch { parsed = {}; }
    const base = { ...DEFAULTS };
    if (typeof parsed.baseUrl === 'string' && validateBaseUrl(parsed.baseUrl).ok) base.baseUrl = validateBaseUrl(parsed.baseUrl).value;
    if (typeof parsed.model === 'string' && validateModel(parsed.model).ok) base.model = parsed.model.trim();
    if (typeof parsed.maxSections === 'number' && validateMaxSections(parsed.maxSections).ok) base.maxSections = Number(parsed.maxSections);
    if (typeof parsed.preview === 'boolean') base.preview = parsed.preview;
    if (typeof parsed.sessionOnly === 'boolean') base.sessionOnly = parsed.sessionOnly;
    return base;
  }

  /** Where the key currently lives: 'session' | 'local' | null (both are searched so it is not lost). */
  function keyLocation() {
    if (S.get(STORAGE_KEYS.key)) return 'session';
    if (L.get(STORAGE_KEYS.key)) return 'local';
    return null;
  }

  const api = {
    /** Settings (no key in enumerable fields); the key is settings.apiKey. */
    load() {
      const base = readBase();
      const loc = keyLocation();
      const key = loc === 'session' ? S.get(STORAGE_KEYS.key) : loc === 'local' ? L.get(STORAGE_KEYS.key) : '';
      return makeSettings(base, key);
    },

    /**
     * Validates and saves. If input.apiKey is empty/unset, the current key is kept (and moved when the storage changes).
     * @throws {SettingsError}
     */
    save(input = {}) {
      const cur = readBase();
      const merged = { ...cur, ...Object.fromEntries(Object.entries(input).filter(([k, v]) => k !== 'apiKey' && v !== undefined)) };
      const errors = {};
      const base = validateBaseUrl(merged.baseUrl);
      const model = validateModel(merged.model);
      const max = validateMaxSections(merged.maxSections);
      if (!base.ok) errors.baseUrl = base.error;
      if (!model.ok) errors.model = model.error;
      if (!max.ok) errors.maxSections = max.error;
      const newKeyRaw = input.apiKey;
      let newKey = null;
      if (newKeyRaw !== undefined && String(newKeyRaw).trim() !== '') {
        const k = validateKey(newKeyRaw);
        if (!k.ok) errors.apiKey = k.error;
        else newKey = k.value;
      }
      if (Object.keys(errors).length) throw new SettingsError(errors);

      const sessionOnly = Boolean(merged.sessionOnly);
      const value = { baseUrl: base.value, model: model.value, maxSections: max.value, preview: Boolean(merged.preview), sessionOnly };
      L.set(STORAGE_KEYS.settings, JSON.stringify(value));

      // Key: exactly one storage. A new key goes there; the old one is moved.
      const loc = keyLocation();
      const existing = loc === 'session' ? S.get(STORAGE_KEYS.key) : loc === 'local' ? L.get(STORAGE_KEYS.key) : null;
      const key = newKey ?? existing;
      L.remove(STORAGE_KEYS.key);
      S.remove(STORAGE_KEYS.key);
      if (key) keyStore(sessionOnly).set(STORAGE_KEYS.key, key);
      return api.load();
    },

    /** Erase everything (key, settings, consent) from both storages. */
    clear() {
      for (const k of Object.values(STORAGE_KEYS)) { L.remove(k); S.remove(k); }
    },

    hasKey: () => Boolean(keyLocation()),
    getKey: () => api.load().apiKey,
    getKeyMask: () => api.load().keyMask,

    /** Consent to send texts to the provider: the host is stored, for another host we ask again. */
    hasConsent: (host) => L.get(STORAGE_KEYS.consent) === String(host),
    setConsent: (host) => L.set(STORAGE_KEYS.consent, String(host)),

    /** true if part of the data lives only in page memory. */
    get memoryOnly() { return flags.memoryOnly; },
    get notice() { return flags.memoryOnly ? MEMORY_NOTICE : ''; },

    /** Readiness of the AI buttons: baseUrl, model and key are present. */
    isConfigured() {
      const s = api.load();
      return Boolean(s.baseUrl && s.model && s.apiKey);
    },
  };
  return api;
}

/** Host from the Base URL for the consent text ('/llm/v1' -> host of the current site). */
export function providerHost(baseUrl, siteHost = '') {
  if (String(baseUrl).startsWith('/')) return siteHost ? `${siteHost} (прокси /llm/ -> роутер)` : 'ваш сервер (прокси /llm/)';
  try { return new URL(baseUrl).host; } catch { return String(baseUrl); }
}
