// Search UI on top of the Pagefind JS API. Only createElement/textContent (no innerHTML).
import { expandQueryDetailed } from './query-expand.js';
import {
  buildLink, excerptToSegments, highlightTerms, MAX_SEARCH_CALLS, MIN_QUERY_LENGTH, pickSections, runSearch,
} from './search-core.js';
import { createVoice, DEFAULT_LANG, normalizeLang } from './voice.js';

const DEBOUNCE_MS = 200;
const MAX_SECTIONS = 3;

function el(doc, tag, props = {}, children = []) {
  const node = doc.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'text') node.textContent = v;
    else if (k === 'class') node.className = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) node.append(c);
  return node;
}

function excerptNode(doc, excerpt) {
  const p = el(doc, 'p', { class: 'result-excerpt' });
  for (const seg of excerptToSegments(excerpt)) {
    p.append(seg.mark ? el(doc, 'mark', { text: seg.text }) : doc.createTextNode(seg.text));
  }
  return p;
}

/**
 * @param {{doc?:Document, base:string, importModule?:(url:string)=>Promise<any>, loadJson?:(url:string)=>Promise<any>}} deps
 */
export function initSearch({ doc = document, base, importModule = (u) => import(u), loadJson } = {}) {
  const input = doc.getElementById('bw-search-input');
  const panel = doc.getElementById('bw-search-panel');
  const status = doc.getElementById('bw-search-status');
  const list = doc.getElementById('bw-search-results');
  if (!input || !panel || !status || !list) return null;

  const fetchJson = loadJson ?? (async (url) => {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  });

  let pagefindPromise = null;
  let vocab = [];
  let synonyms = {};
  let seq = 0;
  let timer = null;
  const listeners = [];
  const state = { query: '', variants: [], pages: [], error: null };

  function loadPagefind() {
    if (!pagefindPromise) {
      pagefindPromise = (async () => {
        const [pf, v, s] = await Promise.all([
          importModule(`${base}pagefind/pagefind.js`),
          fetchJson(`${base}assets/vocab.json`).catch(() => ({ terms: [] })),
          fetchJson(`${base}assets/synonyms.json`).catch(() => ({})),
        ]);
        vocab = Array.isArray(v?.terms) ? v.terms : [];
        synonyms = s && typeof s === 'object' ? s : {};
        if (typeof pf.options === 'function') await pf.options({ baseUrl: base });
        return pf;
      })();
    }
    return pagefindPromise;
  }

  const setStatus = (text) => { status.textContent = text; };
  const showPanel = (on) => { panel.hidden = !on; };

  function clear() {
    seq += 1;
    list.replaceChildren();
    state.query = '';
    state.variants = [];
    state.pages = [];
    state.error = null;
    setStatus('');
    showPanel(false);
    for (const cb of listeners) cb(state);
  }

  function render(variants, pages) {
    const terms = highlightTerms(variants);
    list.replaceChildren();
    for (const page of pages) {
      const d = page.data;
      const title = d.meta?.title || d.url;
      const li = el(doc, 'li', { class: 'result' });
      li.append(el(doc, 'a', { class: 'result-title', href: buildLink(d.url, terms), text: title }));
      li.append(excerptNode(doc, d.excerpt));
      const sections = pickSections(page.subResults, MAX_SECTIONS);
      if (sections.length) {
        const ul = el(doc, 'ul', { class: 'result-sections' });
        for (const s of sections) {
          const item = el(doc, 'li');
          item.append(el(doc, 'a', { href: buildLink(s.url, terms), text: s.title || s.url }));
          ul.append(item);
        }
        li.append(ul);
      }
      list.append(li);
    }
  }

  /**
   * Run a search. extra: voice recognition hypotheses; aiVariants: variants from the AI (after the 6 regular ones).
   * Returns the state (query, variants, pages).
   */
  async function search(text, { extra = [], aiVariants = [] } = {}) {
    const q = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (q.length < MIN_QUERY_LENGTH) { clear(); return state; }
    const my = ++seq;
    showPanel(true);
    setStatus('Поиск…');
    try {
      const pf = await loadPagefind();
      const base6 = expandQueryDetailed(q, { vocab, synonyms, extra });
      const variants = [...base6, ...aiVariants.map((a) => ({ q: a, exact: false }))]
        .filter((v, i, arr) => arr.findIndex((x) => x.q === v.q) === i)
        .slice(0, MAX_SEARCH_CALLS);
      const res = await runSearch(pf, variants);
      if (my !== seq) return state;
      state.query = q;
      state.variants = res.variants;
      state.pages = res.pages;
      state.error = null;
      render(res.variants, res.pages);
      setStatus(res.pages.length ? `Найдено страниц: ${res.pages.length}` : 'Ничего не найдено');
    } catch {
      if (my !== seq) return state;
      state.error = 'unavailable';
      state.pages = [];
      list.replaceChildren();
      setStatus('Поиск недоступен');
    }
    for (const cb of listeners) cb(state);
    return state;
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => search(input.value), DEBOUNCE_MS);
  }

  const links = () => [...list.querySelectorAll('a')];
  function move(delta, from) {
    const all = links();
    if (!all.length) return;
    const i = all.indexOf(from);
    const next = i === -1 ? (delta > 0 ? 0 : all.length - 1) : i + delta;
    if (next < 0) input.focus();
    else all[Math.min(next, all.length - 1)].focus();
  }

  input.addEventListener('input', schedule);
  input.addEventListener('focus', () => { loadPagefind().catch(() => {}); if (state.pages.length) showPanel(true); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1, null); }
    else if (e.key === 'Escape') { showPanel(false); input.blur(); }
    else if (e.key === 'Enter') { clearTimeout(timer); search(input.value); }
  });
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1, doc.activeElement); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1, doc.activeElement); }
    else if (e.key === 'Escape') { showPanel(false); input.focus(); }
  });
  doc.addEventListener('keydown', (e) => {
    const t = e.target;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) { e.preventDefault(); input.focus(); }
  });
  doc.addEventListener('click', (e) => {
    if (!panel.hidden && !e.target.closest?.('#search')) showPanel(false);
  });

  return {
    search,
    clear,
    getState: () => state,
    onResults: (cb) => listeners.push(cb),
    setQuery: (text) => { input.value = text; },
    /** Show a message (voice errors etc.) in the results panel. */
    notify: (text) => { showPanel(true); setStatus(text); },
    input,
    panel,
  };
}

const LANG_KEY = 'bw.voice.lang';
const VOICE_HINT = 'Голосовой ввод: в Chrome/Edge/Safari звук распознаёт сервис производителя браузера; наш сервер аудио не получает.';

/** Microphone button and language switch (ru-RU / en-US). */
export function bindVoice({ doc = document, win = window, controller }) {
  const btn = doc.getElementById('bw-voice-btn');
  const langSel = doc.getElementById('bw-voice-lang');
  if (!btn || !controller) return null;
  let lang = DEFAULT_LANG;
  try { lang = normalizeLang(win.localStorage.getItem(LANG_KEY)); } catch { /* storage unavailable */ }
  if (langSel) langSel.value = lang;

  const ctor = win.SpeechRecognition || win.webkitSpeechRecognition;
  const labels = { idle: 'Голосовой ввод', listening: 'Остановить запись', processing: 'Обработка…' };
  const voice = createVoice({
    ctor,
    isSecureContext: win.isSecureContext,
    onState: (s) => {
      btn.classList.toggle('is-listening', s === 'listening');
      btn.setAttribute('aria-pressed', String(s === 'listening'));
      btn.setAttribute('aria-label', labels[s]);
      btn.title = labels[s];
      if (s === 'listening') controller.notify('Слушаю…');
      else if (s === 'processing') controller.notify('Обработка…');
    },
    onInterim: (t) => controller.setQuery(t),
    onResult: ({ query, alternatives }) => {
      controller.setQuery(query);
      controller.search(query, { extra: alternatives });
    },
    onError: (msg) => controller.notify(msg),
  });

  if (!voice.support.supported) {
    btn.disabled = true;
    btn.title = voice.support.message;
    btn.setAttribute('aria-label', voice.support.message);
  } else {
    btn.title = `${labels.idle}. ${VOICE_HINT}`;
    btn.addEventListener('click', () => voice.toggle(lang));
  }
  if (langSel) {
    langSel.addEventListener('change', () => {
      lang = normalizeLang(langSel.value);
      try { win.localStorage.setItem(LANG_KEY, lang); } catch { /* storage unavailable */ }
    });
  }
  return voice;
}
