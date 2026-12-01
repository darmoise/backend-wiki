// Voice input on the Web Speech API. The recognition constructor and the environment are passed as parameters (tested with a fake).

export const VOICE_LANGS = ['ru-RU', 'en-US'];
export const DEFAULT_LANG = 'ru-RU';

export const VOICE_MESSAGES = {
  'not-allowed': 'Доступ к микрофону запрещён: разрешите его в настройках сайта',
  'service-not-allowed': 'Доступ к микрофону запрещён: разрешите его в настройках сайта',
  'no-speech': 'Речь не распознана',
  'audio-capture': 'Микрофон не найден',
  network: 'Нет связи с сервисом распознавания',
  generic: 'Не удалось распознать речь',
  unsupported: 'Голосовой ввод не поддерживается в этом браузере',
  insecure: 'Голосовой ввод требует HTTPS (или localhost)',
};

/** Message for event.error; null means silent (aborted). */
export function errorMessage(code) {
  if (code === 'aborted') return null;
  return VOICE_MESSAGES[code] ?? VOICE_MESSAGES.generic;
}

/** Support: {supported, reason, message}. */
export function checkSupport({ ctor, isSecureContext }) {
  if (typeof ctor !== 'function') return { supported: false, reason: 'unsupported', message: VOICE_MESSAGES.unsupported };
  if (isSecureContext === false) return { supported: false, reason: 'insecure', message: VOICE_MESSAGES.insecure };
  return { supported: true, reason: null, message: '' };
}

/** A valid language or the default. */
export const normalizeLang = (lang) => (VOICE_LANGS.includes(lang) ? lang : DEFAULT_LANG);

/**
 * @param {{ctor?:Function, isSecureContext?:boolean, onState?:(s:'idle'|'listening'|'processing')=>void,
 *   onInterim?:(text:string)=>void, onResult?:(r:{query:string, alternatives:string[]})=>void, onError?:(msg:string, code:string)=>void}} deps
 */
export function createVoice({ ctor, isSecureContext, onState = () => {}, onInterim = () => {}, onResult = () => {}, onError = () => {} }) {
  const support = checkSupport({ ctor, isSecureContext });
  let rec = null;
  let state = 'idle';
  let final = null;
  let failed = false;
  let busy = false; // from start() to onend (including while the state is still idle)
  const set = (s) => { if (state !== s) { state = s; onState(s); } };

  function start(lang) {
    if (!support.supported || busy) return false;
    busy = true;
    final = null;
    failed = false;
    try {
      rec = new ctor();
      rec.lang = normalizeLang(lang);
      rec.continuous = false;
      rec.interimResults = true;
      rec.maxAlternatives = 3;
      rec.onstart = () => set('listening');
      rec.onresult = (event) => {
        let interim = '';
        for (let i = event.resultIndex ?? 0; i < event.results.length; i += 1) {
          const r = event.results[i];
          if (r.isFinal) {
            const hyps = [];
            for (let a = 0; a < Math.min(r.length ?? 1, 3); a += 1) {
              const t = String(r[a]?.transcript ?? '').trim();
              if (t && !hyps.includes(t)) hyps.push(t);
            }
            if (hyps.length) final = hyps;
          } else {
            interim += r[0]?.transcript ?? '';
          }
        }
        if (interim) onInterim(interim.trim());
        if (final) set('processing');
      };
      rec.onerror = (event) => {
        failed = true;
        const msg = errorMessage(event.error);
        if (msg) onError(msg, event.error);
      };
      rec.onend = () => {
        const f = final;
        rec = null;
        busy = false;
        set('idle');
        if (f && !failed) onResult({ query: f[0], alternatives: f.slice(1) });
      };
      rec.start();
      return true;
    } catch {
      rec = null;
      busy = false;
      set('idle');
      onError(VOICE_MESSAGES.generic, 'start');
      return false;
    }
  }

  function stop() {
    if (rec && state === 'listening') {
      set('processing');
      try { rec.stop(); } catch { /* already stopped */ }
    }
  }

  /** A repeated press stops the recording. */
  function toggle(lang) {
    if (state === 'listening') stop();
    else if (!busy) start(lang);
  }

  return { support, start, stop, toggle, get state() { return state; } };
}
