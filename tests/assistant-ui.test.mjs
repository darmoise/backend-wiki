import test from 'node:test';
import assert from 'node:assert/strict';
import { initAssistant, sourceItems } from '../site/assets/ai/assistant-ui.js';
import { createSettingsStore } from '../site/assets/ai/settings-store.js';

// Minimal fake DOM: exactly what assistant-ui uses.
class El {
  constructor(tag, id) { this.tag = tag; this.id = id; this.children = []; this.attrs = {}; this.listeners = {}; this.hidden = false; this.disabled = false; this.value = ''; this.open = false; this.title = ''; }
  append(...c) { this.children.push(...c); }
  replaceChildren(...c) { this.children = c; }
  setAttribute(k, v) { this.attrs[k] = v; if (k === 'hidden') this.hidden = true; if (k === 'disabled') this.disabled = true; }
  addEventListener(t, fn) { (this.listeners[t] ??= []).push(fn); }
  fire(t, ev = {}) { return Promise.all((this.listeners[t] ?? []).map((f) => f(ev))); }
  set textContent(v) { this._t = v; }
  get textContent() { return this._t; }
  showModal() { this.open = true; }
  close() { this.open = false; this.fire('close'); }
  remove() { this.removed = true; }
  focus() {}
}
function makeDom() {
  const ids = {};
  for (const id of ['bw-ai-rephrase', 'bw-ai-ask', 'bw-ai-answer', 'bw-ai-stop']) ids[id] = new El('x', id);
  ids['bw-ai-stop'].hidden = true;
  const body = new El('body');
  const doc = { getElementById: (id) => ids[id] ?? null, createElement: (t) => new El(t), createTextNode: (t) => ({ text: t }), body };
  return { doc, ids, body };
}
const KEY = 'sk-TESTKEY_assistant_0000000000000000000000';

function setup(state = { pages: [], query: '' }) {
  const { doc, ids, body } = makeDom();
  const store = createSettingsStore({});
  store.save({ apiKey: KEY });
  const notes = [];
  const input = new El('input'); input.value = 'постгрес';
  const controller = { input, notify: (t) => notes.push(t), getState: () => state, onResults() {}, search: async () => {} };
  initAssistant({ doc, win: { location: { host: 'wiki.example.com' } }, base: '/', store, controller });
  return { ids, body, notes, input, store };
}
const dialogs = (body) => body.children.filter((c) => c.tag === 'dialog' && !c.removed);

test('while the consent dialog is open, a repeated click does not open a second one', async () => {
  const { ids, body } = setup();
  const first = ids['bw-ai-rephrase'].fire('click');
  await new Promise((r) => setTimeout(r, 0));
  await ids['bw-ai-rephrase'].fire('click');
  assert.equal(dialogs(body).length, 1);
  assert.equal(ids['bw-ai-rephrase'].disabled, true);
  dialogs(body)[0].children.at(-1).children[1].fire('click'); // "Cancel"
  await first;
  assert.equal(ids['bw-ai-rephrase'].disabled, false);
});

test('"Stop" and Esc cancel waiting for the AI answer', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('a'), { name: 'AbortError' }))));
  try {
    for (const how of ['stop', 'esc']) {
      const { ids, body, notes, input, store } = setup();
      store.setConsent('wiki.example.com (прокси /llm/ -> роутер)');
      const run = ids['bw-ai-rephrase'].fire('click');
      await new Promise((r) => setTimeout(r, 5));
      assert.equal(dialogs(body).length, 0, 'consent already exists');
      assert.equal(ids['bw-ai-stop'].hidden, false, 'the Stop button is visible during the request');
      if (how === 'stop') await ids['bw-ai-stop'].fire('click'); else await input.fire('keydown', { key: 'Escape' });
      await run;
      assert.equal(notes.at(-1), 'Остановлено');
      assert.equal(ids['bw-ai-stop'].hidden, true);
    }
  } finally { globalThis.fetch = realFetch; }
});

test('sources: an unsafe URL is shown as text, a safe one as a link', () => {
  const items = sourceItems([{ url: '/pg/#a', title: 'PG' }, { url: 'javascript:alert(1)', title: 'bad' }, { url: '//evil.example/x', title: 'e' }, { url: 'https://evil.example/', title: '' }], '/');
  assert.deepEqual(items, [
    { text: 'PG', href: '/pg/#a' },
    { text: 'bad', href: null },
    { text: 'e', href: null },
    { text: 'https://evil.example/', href: null },
  ]);
});

test('"Ask AI": a double click on first consent opens one dialog', async () => {
  const { ids, body } = setup({ pages: [{ data: { url: '/a/', meta: { title: 'A' } }, subResults: [] }], query: 'q' });
  const first = ids['bw-ai-ask'].fire('click');
  await new Promise((r) => setTimeout(r, 0));
  await ids['bw-ai-ask'].fire('click');
  assert.equal(dialogs(body).length, 1);
  assert.equal(ids['bw-ai-ask'].disabled, true);
  dialogs(body)[0].children.at(-1).children[1].fire('click'); // "Cancel"
  await first;
  assert.equal(ids['bw-ai-ask'].disabled, false);
});
