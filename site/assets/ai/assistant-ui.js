// AI assistant: "AI: refine" (query rephrasing) and "Ask AI" (answer based on the found sections).
// The AI is called ONLY on an explicit button press. Only createElement/textContent.
import { chat } from './llm-client.js';
import { buildAnswerPrompt, buildRephrasePrompt, limitSections, parseRephraseResponse } from './prompts.js';
import { isSafeHref, renderAnswer } from './safe-markdown.js';
import { domToNodes, loadSections, selectSections } from './section-text.js';
import { providerHost } from './settings-store.js';

/** Items of the "Sources" list: href only if the path belongs to our site, otherwise the source is shown as text. */
export function sourceItems(sources, base = '/') {
  return sources.map((s) => ({ text: s.title || s.url, href: isSafeHref(s.url, base) ? s.url : null }));
}

export const NOT_CONFIGURED_HINT = 'Настройте ИИ в разделе Настройки';

function el(doc, tag, props = {}, children = []) {
  const n = doc.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'text') n.textContent = v;
    else if (k === 'class') n.className = v;
    else if (v !== false && v !== null && v !== undefined) n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) n.append(c);
  return n;
}

/** Modal confirmation (<dialog>); Promise<boolean>. */
export function confirmDialog(doc, { title, lines = [], ok = 'Продолжить', cancel = 'Отмена' }) {
  return new Promise((resolve) => {
    const dlg = el(doc, 'dialog', { class: 'bw-dialog', 'aria-label': title });
    const okBtn = el(doc, 'button', { type: 'button', text: ok });
    const noBtn = el(doc, 'button', { type: 'button', text: cancel });
    dlg.append(el(doc, 'h2', { text: title }), ...lines, el(doc, 'div', { class: 'bw-actions' }, [okBtn, noBtn]));
    let result = false;
    const done = (v) => { result = v; dlg.close?.(); };
    okBtn.addEventListener('click', () => done(true));
    noBtn.addEventListener('click', () => done(false));
    dlg.addEventListener('close', () => { dlg.remove(); resolve(result); });
    doc.body.append(dlg);
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
    noBtn.focus();
  });
}

/**
 * @param {{doc?:Document, win?:Window, base:string, store:object, controller:object}} deps
 */
export function initAssistant({ doc = document, win = window, base, store, controller }) {
  const rephraseBtn = doc.getElementById('bw-ai-rephrase');
  const askBtn = doc.getElementById('bw-ai-ask');
  const answerBox = doc.getElementById('bw-ai-answer');
  const stopBtn0 = doc.getElementById('bw-ai-stop');
  if (!rephraseBtn || !askBtn || !answerBox) return null;

  let abort = null;
  let busy = false;

  function updateButtons() {
    const configured = store.isConfigured();
    const hasResults = controller.getState().pages.length > 0;
    rephraseBtn.disabled = busy || !configured;
    askBtn.disabled = busy || !configured || !hasResults;
    const hint = configured ? '' : NOT_CONFIGURED_HINT;
    rephraseBtn.title = hint || 'ИИ: уточнить запрос (платный запрос к модели)';
    askBtn.title = hint || (hasResults ? 'Спросить ИИ по найденным секциям (платный запрос)' : 'Сначала выполните поиск');
  }

  async function ensureConsent(settings) {
    const host = providerHost(settings.baseUrl, win.location?.host);
    if (store.hasConsent(host)) return true;
    const ok = await confirmDialog(doc, {
      title: 'Отправка данных провайдеру',
      lines: [el(doc, 'p', { text: `Тексты найденных страниц будут отправлены провайдеру (${host}). Продолжить?` })],
    });
    if (ok) store.setConsent(host);
    return ok;
  }

  // ---- rephrasing: only the query text is sent ----
  async function rephrase() {
    const q = controller.input.value.trim();
    if (q.length < 2 || busy) return;
    busy = true; updateButtons(); // busy is set before the consent dialog: a repeated click will not open a second dialog
    const settings = store.load();
    try {
      if (!(await ensureConsent(settings))) return;
      controller.notify('ИИ уточняет запрос…');
      abort = new AbortController();
      if (stopBtn0) stopBtn0.hidden = false;
      const r = await chat(settings, buildRephrasePrompt(q), { stream: false, maxTokens: 150, signal: abort.signal, onStatus: (s) => controller.notify(s.message) });
      if (r.aborted) { controller.notify('Остановлено'); return; }
      const terms = parseRephraseResponse(r.text);
      await controller.search(q, { aiVariants: terms });
      if (!terms.length) controller.notify('ИИ не предложил дополнительных слов');
    } catch (err) {
      controller.notify(err.userMessage ?? 'Не удалось уточнить запрос');
    } finally {
      busy = false; abort = null; if (stopBtn0) stopBtn0.hidden = true; updateButtons();
    }
  }

  // "Stop" and Esc cancel waiting for the answer and the pause before a retry
  const stopRephrase = () => abort?.abort();
  stopBtn0?.addEventListener('click', stopRephrase);
  controller.input.addEventListener('keydown', (e) => { if (e.key === 'Escape') stopRephrase(); });

  // ---- answer based on sections ----
  const parseHtml = (html) => domToNodes(new win.DOMParser().parseFromString(html, 'text/html'));

  async function ask() {
    if (busy) return;
    const state = controller.getState();
    const settings = store.load();
    if (!state.pages.length) return;
    busy = true; updateButtons(); // busy is set before the consent dialog: a repeated click will not open a second dialog
    try {
      if (!(await ensureConsent(settings))) return;
      answerBox.replaceChildren(el(doc, 'p', { class: 'bw-muted', text: 'Собираю текст секций…' }));
      const descs = selectSections(state.pages, settings.maxSections);
      const loaded = await loadSections(descs, { fetchImpl: (u, o) => win.fetch(u, o), parseHtml });
      const sections = limitSections(loaded);
      if (!sections.length) { answerBox.replaceChildren(el(doc, 'p', { text: 'Не удалось получить текст найденных секций' })); return; }
      if (settings.preview && !(await showPreview(sections, state.query))) { answerBox.replaceChildren(); return; }
      await runAnswer(settings, state.query, sections);
    } finally {
      busy = false; updateButtons();
    }
  }

  function showPreview(sections, question) {
    const total = sections.reduce((s, x) => s + x.text.length, 0);
    const list = el(doc, 'ol', { class: 'bw-preview' });
    for (const s of sections) {
      list.append(el(doc, 'li', { text: `${s.pageTitle}${s.sectionTitle ? ` — ${s.sectionTitle}` : ''} (${s.url}) — ${s.text.length} симв.` }));
    }
    return confirmDialog(doc, {
      title: 'Будет отправлено провайдеру',
      lines: [list, el(doc, 'p', { text: `Всего символов во фрагментах: ${total}` }), el(doc, 'p', { text: `Вопрос: ${question}` })],
      ok: 'Отправить',
    });
  }

  async function runAnswer(settings, question, sections) {
    const sources = sections.map((s) => ({ url: s.url, title: s.sectionTitle || s.pageTitle }));
    const prompt = buildAnswerPrompt({ question, sections });
    const view = el(doc, 'div', { class: 'bw-answer' });
    const status = el(doc, 'div', { class: 'bw-muted', role: 'status' });
    const stopBtn = el(doc, 'button', { type: 'button', text: 'Стоп' });
    const copyBtn = el(doc, 'button', { type: 'button', text: 'Копировать', disabled: true });
    const retryBtn = el(doc, 'button', { type: 'button', text: 'Повторить', hidden: true });
    const controls = el(doc, 'div', { class: 'bw-actions' }, [stopBtn, copyBtn, retryBtn]);
    answerBox.replaceChildren(view, status, controls);

    let text = '';
    abort = new AbortController();
    stopBtn.addEventListener('click', () => abort?.abort());
    copyBtn.addEventListener('click', async () => {
      try { await win.navigator.clipboard.writeText(text); copyBtn.textContent = 'Скопировано'; } catch { copyBtn.textContent = 'Ошибка'; }
    });
    retryBtn.addEventListener('click', () => { if (!busy) { busy = true; updateButtons(); runAnswer(settings, question, sections).finally(() => { busy = false; updateButtons(); }); } });

    let usage = null;
    try {
      const r = await chat(settings, prompt, {
        stream: true,
        signal: abort.signal,
        onStatus: (s) => { status.textContent = s.message; },
        onText: (piece) => { text += piece; renderAnswer(doc, view, text, sources, base); },
      });
      usage = r.usage;
      text = r.text || text;
      renderAnswer(doc, view, text, sources, base);
      status.textContent = r.aborted ? 'Остановлено' : '';
    } catch (err) {
      text = err.partial || text;
      if (text) renderAnswer(doc, view, text, sources, base);
      status.textContent = err.userMessage ?? 'Ошибка запроса';
      retryBtn.hidden = false;
    } finally {
      stopBtn.disabled = true;
      copyBtn.disabled = !text;
      abort = null;
    }
    if (usage?.total_tokens) status.textContent = `${status.textContent ? `${status.textContent} · ` : ''}Токенов: ${usage.total_tokens}`;
    const src = el(doc, 'ol', { class: 'bw-sources' });
    for (const item of sourceItems(sources, base)) {
      const li = el(doc, 'li');
      li.append(item.href ? el(doc, 'a', { href: item.href, text: item.text }) : doc.createTextNode(item.text));
      src.append(li);
    }
    answerBox.append(el(doc, 'p', { class: 'bw-muted', text: 'Источники:' }), src);
  }

  rephraseBtn.addEventListener('click', rephrase);
  askBtn.addEventListener('click', ask);
  controller.onResults(updateButtons);
  updateButtons();
  return { refresh: updateButtons };
}
