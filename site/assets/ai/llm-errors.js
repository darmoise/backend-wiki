// Errors of an OpenAI-compatible API: body parsing, message table, secret redaction.

const HIDDEN = '[скрыто]';

/** Removes the key, Bearer tokens and key-like strings from the text. */
export function redact(text, key = '') {
  let out = String(text ?? '');
  if (key && String(key).length >= 4) out = out.split(String(key)).join(HIDDEN);
  return out
    .replace(/Bearer\s+\S+/gi, HIDDEN)
    .replace(/\b[a-z0-9]{2,6}_sk_[A-Za-z0-9_-]+/g, HIDDEN) // prefixes like abc_sk_…
    .replace(/\bsk-[A-Za-z0-9_-]{16,}/g, HIDDEN);
}

/** Parses an error body: {code,message,type,param} or null (not JSON, e.g. HTML from a proxy). */
export function parseErrorBody(text) {
  let data;
  try { data = JSON.parse(text); } catch { return null; }
  const e = data?.error;
  if (typeof e === 'string') return { code: null, message: e, type: null, param: null };
  if (e && typeof e === 'object') {
    return { code: e.code ?? null, message: typeof e.message === 'string' ? e.message : '', type: e.type ?? null, param: e.param ?? null };
  }
  return null;
}

export class LlmError extends Error {
  /**
   * @param {string} userMessage safe text for the user
   * @param {{status?:number, code?:string|null, kind?:string, retryable?:boolean, retryAfterSec?:number|null, partial?:string}} [info]
   */
  constructor(userMessage, info = {}) {
    super(userMessage);
    this.name = 'LlmError';
    this.userMessage = userMessage;
    this.status = info.status ?? null;
    this.code = info.code ?? null;
    this.kind = info.kind ?? 'http';
    this.retryable = Boolean(info.retryable);
    this.retryAfterSec = info.retryAfterSec ?? null;
    this.partial = info.partial ?? '';
  }
}

/** Retry-After: seconds (a number) or an HTTP date. */
export function parseRetryAfter(value, now = Date.now()) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (Number.isFinite(n) && n >= 0) return Math.ceil(n);
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : Math.max(0, Math.ceil((t - now) / 1000));
}

/**
 * HTTP error response -> LlmError via the table.
 * @param {{status:number, bodyText?:string, retryAfter?:string|null, key?:string}} r
 */
export function httpError({ status, bodyText = '', retryAfter = null, key = '' }) {
  const body = parseErrorBody(bodyText);
  const code = body?.code ?? null;
  const msg = redact(body?.message ?? '', key).trim();
  const info = { status, code, kind: 'http' };

  if (status === 400) {
    if (code === 'unsupported_parameter') return new LlmError(`Сервер API не принял параметр (${redact(body?.param ?? '?', key)}). Это ошибка приложения, сообщите разработчику`, info);
    if (code === 'context_length_exceeded') return new LlmError('Слишком большой контекст: уменьшите число секций в настройках', info);
    return new LlmError(msg || 'Некорректный запрос (400)', info);
  }
  if (status === 401) return new LlmError('Ключ не принят', info);
  if (status === 403) return new LlmError('Доступ запрещён (ключ, модель недоступна ключу или Origin не разрешён сервером)', info);
  if (status === 404) return new LlmError('Модель/путь не найден (проверьте Base URL и модель)', info);
  if (status === 405) return new LlmError('Метод не поддерживается этим адресом (проверьте Base URL и настройки прокси /llm/)', info);
  if (status === 429) {
    if (code === 'insufficient_quota') return new LlmError('Недостаточно средств/квоты у ключа', info);
    // Retry only for rate_limit_exceeded and for 429 without a code (empty/non-JSON body, e.g. nginx limit_req). An unknown code is not retried: the request is paid.
    const retryable = code === 'rate_limit_exceeded' || code === null;
    return new LlmError('Слишком много запросов (лимит скорости)', { ...info, retryable, retryAfterSec: parseRetryAfter(retryAfter) });
  }
  if (status === 502 || status === 503) return new LlmError(`Сервис временно недоступен (${status})`, { ...info, retryable: true });
  if (status === 500 || status === 504) return new LlmError(`Ошибка сервиса (${status}). Запрос платный, поэтому повтор — только вручную`, info);
  return new LlmError(msg ? `Ошибка ${status}: ${msg}` : `Ошибка HTTP ${status}${body ? '' : ' (ответ не распознан)'}`, info);
}

/** Network error of fetch (TypeError: Failed to fetch). */
export function networkError(host) {
  return new LlmError(
    `Не удалось связаться с ${host}. Для прямого Base URL нужны CORS у провайдера и origin этого сайта в connect-src; подробности — в README → Diagnostics`,
    { kind: 'network' },
  );
}

const CODE_STATUS = {
  rate_limit_exceeded: 429, insufficient_quota: 429, context_length_exceeded: 400, unsupported_parameter: 400,
  invalid_api_key: 401, authentication_error: 401, permission_denied: 403, model_not_found: 404,
};

/** Error from data: {"error":…} in the middle of a stream: message via the table (status is derived from code), no automatic retry. */
export function streamErrorChunk(errorObj, { key = '', partial = '' } = {}) {
  const status = Number(errorObj?.status) || CODE_STATUS[errorObj?.code] || 0;
  const e = httpError({ status, bodyText: JSON.stringify({ error: errorObj }), key });
  const text = status ? e.userMessage : redact(errorObj?.message ?? 'Ошибка в потоке ответа', key);
  return new LlmError(text, { status: e.status, code: e.code, kind: 'stream-error', retryable: false, partial });
}

export const modelAccessError = () => new LlmError('Нет доступа к модели у этого ключа', { kind: 'model' });
export const truncatedError = (partial) => new LlmError('Поток оборван', { kind: 'truncated', partial });
export const timeoutError = (what) => new LlmError(what === 'first-byte' ? 'Сервис не ответил за 30 секунд' : 'Превышено время ожидания ответа (120 секунд)', { kind: 'timeout' });
