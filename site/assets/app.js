// Site entry point (ES module). Theme, menu, code copying, search.
import { bindVoice, initSearch } from './search/search-ui.js';
import { createSettingsStore } from './ai/settings-store.js';
import { createSettingsUI } from './ai/settings-ui.js';
import { listModels, testConnection } from './ai/llm-client.js';
import { initAssistant } from './ai/assistant-ui.js';

const root = document.documentElement;
const base = root.dataset.base || '/';

// Theme: system by default, the toggle stores the choice in localStorage.
const themeBtn = document.getElementById('theme-toggle');
if (themeBtn) {
  themeBtn.addEventListener('click', () => {
    const current = root.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    const next = current === 'dark' ? 'light' : 'dark';
    root.dataset.theme = next;
    try { localStorage.setItem('theme', next); } catch (e) { /* storage unavailable */ }
  });
}

// Side menu on narrow screens.
const menuBtn = document.getElementById('menu-toggle');
if (menuBtn) menuBtn.addEventListener('click', () => document.body.classList.toggle('nav-open'));
const current = document.querySelector('.sidebar a[aria-current="page"]');
if (current && current.scrollIntoView) current.scrollIntoView({ block: 'center' });

// The "Copy" button on code blocks.
document.querySelectorAll('main pre').forEach((pre) => {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'copy-btn';
  btn.textContent = 'Копировать';
  btn.addEventListener('click', () => {
    const code = pre.querySelector('code');
    const text = (code || pre).innerText;
    const done = (ok) => {
      btn.textContent = ok ? 'Скопировано' : 'Ошибка';
      setTimeout(() => { btn.textContent = 'Копировать'; }, 1500);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => done(true), () => done(false));
    } else {
      done(false);
    }
  });
  pre.appendChild(btn);
});

// Highlighting of the found terms after navigation (?highlight=...). addStyles:false: Pagefind does not inject <style> (CSP style-src 'self').
// typeof check: an id in the content must not replace the global object (DOM clobbering).
if (typeof window.PagefindHighlight === 'function') {
  new window.PagefindHighlight({ highlightParam: 'highlight', addStyles: false });
}

// Search.
const search = initSearch({ base });
if (search) bindVoice({ controller: search });

// AI settings: browser storages are injected (an unavailable storage -> page memory).
const pick = (name) => { try { return window[name]; } catch { return undefined; } };
export const settingsStore = createSettingsStore({ local: pick('localStorage'), session: pick('sessionStorage') });
let assistant = null;
if (search) assistant = initAssistant({ base, store: settingsStore, controller: search });
const settingsBtn = document.getElementById('bw-ai-settings');
if (settingsBtn) {
  const settingsUI = createSettingsUI({
    store: settingsStore,
    onChange: () => assistant?.refresh(),
    llm: { listModels: (s) => listModels(s), testConnection: (s, step) => testConnection(s, step) },
  });
  settingsBtn.addEventListener('click', () => settingsUI.open());
}
export { search };
