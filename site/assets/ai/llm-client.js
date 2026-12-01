// Client for an OpenAI-compatible API (chat/completions, models). fetch and timers are injected (tests).
import { httpError, LlmError, modelAccessError, networkError, timeoutError } from './llm-errors.js';
import { readChatStream } from './sse.js';
import { providerHost } from './settings-store.js';

export const REQUEST_TIMEOUT_MS = 120_000;
export const FIRST_BYTE_TIMEOUT_MS = 30_000;
export const MAX_RETRIES = 2;
export const MAX_RETRY_WAIT_SEC = 30;
const BACKOFF_SEC = [1, 3];
export const DEFAULT_MAX_TOKENS = 800;

/** The only fields sent in the request body (strict whitelist). */
export const ALLOWED_BODY_KEYS = ['model', 'messages', 'stream', 'stream_options', 'max_tokens'];

/** messages: exactly one user message (maximum compatibility with OpenAI-compatible servers; instructions are inlined into the text). */
export function buildMessages(content) {
  if (typeof content !== 'string' || !content.trim()) throw new Error('Пустой запрос к модели');
  const messages = [{ role: 'user', content }];
  assertMessages(messages);
  return messages;
}

export function assertMessages(messages) {
  if (!Array.isArray(messages) || messages.length === 0) throw new Error('messages пуст');
  if (messages[0].role !== 'user' || messages[messages.length - 1].role !== 'user') {
    throw new Error('Первое и последнее сообщение должны иметь роль user');
  }
  if (messages.some((m) => m.role !== 'user')) throw new Error('Допустима только роль user');
}

export function buildBody({ model, content, stream = true, maxTokens = DEFAULT_MAX_TOKENS }) {
  const body = { model, messages: buildMessages(content), stream: Boolean(stream) };
  if (stream) body.stream_options = { include_usage: true };
  body.max_tokens = maxTokens;
  return body;
}

const defaultSleep = (ms, signal) =>
  new Promise((resolve) => {
    if (signal?.aborted) return resolve(false);
    const t = setTimeout(() => resolve(true), ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); resolve(false); }, { once: true });
  });

const hostOf = (settings) => providerHost(settings.baseUrl);
const authHeaders = (key) => ({ Authorization: `Bearer ${key}` });

/** fetch with policies: no cookies, no referrer, no cache. */
function doFetch(fetchImpl, url, { method, key, body, signal }) {
  return fetchImpl(url, {
    method,
    headers: { ...authHeaders(key), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    cache: 'no-store',
  });
}

/**
 * A chat/completions request.
 * @param {{baseUrl:string, model:string, apiKey:string}} settings
 * @param {string} content text of the single user message
 * @param {{stream?:boolean, maxTokens?:number, signal?:AbortSignal, onText?:Function, onStatus?:Function,
 *   fetchImpl?:Function, sleep?:Function, timers?:{setTimeout:Function, clearTimeout:Function}}} [opts]
 * @returns {Promise<{text:string, usage:object|null, aborted:boolean}>}
 * @throws {LlmError}
 */
export async function chat(settings, content, {
  stream = true, maxTokens = DEFAULT_MAX_TOKENS, signal, onText = () => {}, onStatus = () => {},
  fetchImpl = globalThis.fetch, sleep = defaultSleep, timers = { setTimeout, clearTimeout },
} = {}) {
  const key = settings.apiKey;
  const url = `${settings.baseUrl}/chat/completions`;
  const body = buildBody({ model: settings.model, content, stream, maxTokens });

  for (let attempt = 0; ; attempt += 1) {
    const ac = new AbortController();
    let timeoutKind = null;
    const onUserAbort = () => ac.abort();
    if (signal?.aborted) return { text: '', usage: null, aborted: true };
    signal?.addEventListener('abort', onUserAbort, { once: true });
    const total = timers.setTimeout(() => { timeoutKind = 'total'; ac.abort(); }, REQUEST_TIMEOUT_MS);
    const first = timers.setTimeout(() => { timeoutKind = 'first-byte'; ac.abort(); }, FIRST_BYTE_TIMEOUT_MS);
    const cleanup = () => {
      timers.clearTimeout(total);
      timers.clearTimeout(first);
      signal?.removeEventListener('abort', onUserAbort);
    };

    try {
      let res;
      try {
        res = await doFetch(fetchImpl, url, { method: 'POST', key, body, signal: ac.signal });
      } catch (err) {
        if (timeoutKind) throw timeoutError(timeoutKind);
        if (signal?.aborted || err?.name === 'AbortError') return { text: '', usage: null, aborted: true };
        throw networkError(hostOf(settings));
      }
      timers.clearTimeout(first);

      if (!res.ok) {
        const bodyText = await res.text().catch(() => '');
        const err = httpError({ status: res.status, bodyText, retryAfter: res.headers?.get?.('retry-after') ?? null, key });
        if (err.retryable && attempt < MAX_RETRIES) {
          const wait = err.status === 429 && err.retryAfterSec !== null ? err.retryAfterSec : BACKOFF_SEC[attempt];
          if (wait > MAX_RETRY_WAIT_SEC) throw new LlmError(`${err.userMessage}. Повторите через ${wait} с`, { ...err, retryable: false });
          cleanup();
          onStatus({ type: 'retry', seconds: wait, attempt: attempt + 1, message: `Повтор через ${wait} с` });
          const slept = await sleep(wait * 1000, signal);
          if (!slept) return { text: '', usage: null, aborted: true };
          continue;
        }
        throw err;
      }

      if (stream) {
        try {
          const r = await readChatStream(res.body, { onText, signal: signal ?? ac.signal, key });
          return { text: r.text, usage: r.usage, aborted: r.aborted };
        } catch (err) {
          if (timeoutKind) throw timeoutError(timeoutKind);
          throw err;
        }
      }
      const json = await res.json();
      return { text: json?.choices?.[0]?.message?.content ?? '', usage: json?.usage ?? null, aborted: false };
    } finally {
      cleanup();
    }
  }
}

/** GET /models -> array of ids. */
export async function listModels(settings, { fetchImpl = globalThis.fetch, signal } = {}) {
  let res;
  try {
    res = await doFetch(fetchImpl, `${settings.baseUrl}/models`, { method: 'GET', key: settings.apiKey, signal });
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') return [];
    throw networkError(hostOf(settings));
  }
  const text = await res.text().catch(() => '');
  if (!res.ok) throw httpError({ status: res.status, bodyText: text, retryAfter: res.headers?.get?.('retry-after') ?? null, key: settings.apiKey });
  let json;
  try { json = JSON.parse(text); } catch { throw new LlmError('Ответ /models не распознан', { kind: 'bad-response' }); }
  const items = Array.isArray(json?.data) ? json.data : Array.isArray(json) ? json : [];
  return items.map((m) => (typeof m === 'string' ? m : m?.id)).filter(Boolean);
}

/** Connection check: GET /models, then a short non-streaming chat. report(text) gets the result step by step. */
export async function testConnection(settings, report = () => {}, opts = {}) {
  const models = await listModels(settings, opts);
  report(`OK GET /models: моделей ${models.length}`);
  if (models.length && !models.includes(settings.model)) throw modelAccessError();
  const r = await chat(settings, 'Привет', { ...opts, stream: false, maxTokens: 64 });
  const usage = r.usage?.total_tokens ? `, токенов: ${r.usage.total_tokens}` : '';
  report(`OK POST /chat/completions: ответ получен${usage}`);
  return { models, reply: r.text };
}
