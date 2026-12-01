// The "AI settings" panel (<dialog>). Only createElement/textContent; the key is cleared from the field after saving.
import { KNOWN_MODELS, SettingsError } from './settings-store.js';

export const WARNING_TEXT =
  'Ключ хранится только в этом браузере. Любой скрипт на этой странице и расширения браузера могут его прочитать. ' +
  'При режиме /llm/ (по умолчанию) запросы с ключом проходят транзитом через ваш сервер; он ключ не сохраняет и не логирует. Запросы платные.';
export const PAID_TEST_NOTE = 'Проверка отправляет один короткий платный запрос.';

function el(doc, tag, props = {}, children = []) {
  const n = doc.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'text') n.textContent = v;
    else if (k === 'class') n.className = v;
    else if (v === true) n.setAttribute(k, '');
    else if (v !== false && v !== null && v !== undefined) n.setAttribute(k, v);
  }
  for (const c of children) n.append(c);
  return n;
}

/**
 * @param {{doc?:Document, store:object, llm?:{listModels:Function, testConnection:Function}|null, onChange?:Function}} deps
 */
export function createSettingsUI({ doc = document, store, llm = null, onChange = () => {} }) {
  let dialog = null;
  let f = {}; // form fields

  const label = (text, control, hint) => {
    const wrap = el(doc, 'div', { class: 'bw-field' });
    wrap.append(el(doc, 'label', { text, for: control.id }), control);
    if (hint) wrap.append(el(doc, 'small', { text: hint, class: 'bw-hint' }));
    return wrap;
  };
  const check = (id, text) => {
    const box = el(doc, 'input', { id, type: 'checkbox' });
    return { box, row: el(doc, 'div', { class: 'bw-field bw-check' }, [box, el(doc, 'label', { text, for: id })]) };
  };

  function build() {
    dialog = el(doc, 'dialog', { id: 'bw-settings', class: 'bw-dialog', 'aria-labelledby': 'bw-settings-title' });
    const title = el(doc, 'h2', { id: 'bw-settings-title', text: 'Настройки ИИ' });
    const warn = el(doc, 'p', { class: 'bw-warning', text: WARNING_TEXT });
    f.notice = el(doc, 'p', { class: 'bw-notice', role: 'status' });

    f.base = el(doc, 'input', { id: 'bw-set-base', type: 'text', autocomplete: 'off', spellcheck: 'false' });
    f.modelSel = el(doc, 'select', { id: 'bw-set-model' });
    for (const m of KNOWN_MODELS) f.modelSel.append(el(doc, 'option', { value: m, text: m }));
    f.modelSel.append(el(doc, 'option', { value: '__custom', text: 'своё значение…' }));
    f.modelCustom = el(doc, 'input', { id: 'bw-set-model-custom', type: 'text', autocomplete: 'off', spellcheck: 'false', placeholder: 'название модели', hidden: true });
    f.loadModels = el(doc, 'button', { type: 'button', id: 'bw-set-load-models', text: 'Загрузить список' });
    f.key = el(doc, 'input', { id: 'bw-set-key', type: 'password', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
    f.keyMask = el(doc, 'small', { class: 'bw-hint', id: 'bw-set-keymask' });
    const session = check('bw-set-session', 'Хранить только до закрытия вкладки');
    f.session = session.box;
    f.max = el(doc, 'input', { id: 'bw-set-max', type: 'number', min: '1', max: '8', step: '1' });
    const preview = check('bw-set-preview', 'Показывать предпросмотр отправляемого');
    f.preview = preview.box;

    f.save = el(doc, 'button', { type: 'button', id: 'bw-set-save', text: 'Сохранить' });
    f.test = el(doc, 'button', { type: 'button', id: 'bw-set-test', text: 'Проверить' });
    f.clear = el(doc, 'button', { type: 'button', id: 'bw-set-clear', text: 'Стереть всё' });
    f.close = el(doc, 'button', { type: 'button', id: 'bw-set-close', text: 'Закрыть' });
    f.status = el(doc, 'div', { id: 'bw-set-status', class: 'bw-status', role: 'status', 'aria-live': 'polite' });

    const modelRow = label('Модель', f.modelSel);
    modelRow.append(f.modelCustom, f.loadModels);
    const keyRow = label('API-ключ', f.key);
    keyRow.append(f.keyMask);

    dialog.append(
      title, warn, f.notice,
      label('Base URL', f.base, 'По умолчанию /llm/v1 (через ваш сервер); или прямой URL роутера, если на нём включён CORS.'),
      modelRow, keyRow, session.row,
      label('Макс. секций в ответе ИИ (1–8)', f.max),
      preview.row,
      el(doc, 'div', { class: 'bw-actions' }, [f.save, f.test, f.clear, f.close]),
      el(doc, 'small', { class: 'bw-hint', text: PAID_TEST_NOTE }),
      f.status,
    );
    doc.body.append(dialog);

    f.modelSel.addEventListener('change', syncModelCustom);
    f.save.addEventListener('click', () => { save(); });
    f.test.addEventListener('click', () => { runTest(); });
    f.clear.addEventListener('click', clearAll);
    f.close.addEventListener('click', close);
    f.loadModels.addEventListener('click', loadModels);
    dialog.addEventListener('cancel', () => { f.key.value = ''; });
  }

  const say = (text, bad = false) => {
    f.status.textContent = text;
    f.status.classList.toggle('bw-error', bad);
  };
  const lines = (arr) => { f.status.replaceChildren(...arr.map((t) => el(doc, 'div', { text: t }))); };

  function syncModelCustom() {
    f.modelCustom.hidden = f.modelSel.value !== '__custom';
  }
  const currentModel = () => (f.modelSel.value === '__custom' ? f.modelCustom.value : f.modelSel.value);

  function fill() {
    const s = store.load();
    f.base.value = s.baseUrl;
    if (KNOWN_MODELS.includes(s.model) || [...f.modelSel.options].some((o) => o.value === s.model)) {
      f.modelSel.value = s.model;
    } else {
      f.modelSel.value = '__custom';
      f.modelCustom.value = s.model;
    }
    syncModelCustom();
    f.key.value = '';
    f.keyMask.textContent = s.hasKey ? `Ключ сохранён: ${s.keyMask}` : 'Ключ не задан';
    f.session.checked = s.sessionOnly;
    f.max.value = String(s.maxSections);
    f.preview.checked = s.preview;
    f.notice.textContent = store.notice;
    f.status.textContent = '';
  }

  /** Saves the form. Returns true on success. The key field is cleared. */
  function save() {
    try {
      const typedKey = f.key.value.trim();
      store.save({
        baseUrl: f.base.value,
        model: currentModel(),
        apiKey: typedKey,
        sessionOnly: f.session.checked,
        maxSections: Number(f.max.value),
        preview: f.preview.checked,
      });
      fill();
      say('Сохранено');
      onChange();
      return true;
    } catch (err) {
      if (err instanceof SettingsError) say(Object.values(err.errors).join('; '), true);
      else say('Не удалось сохранить настройки', true);
      return false;
    }
  }

  function clearAll() {
    store.clear();
    fill();
    say('Ключ и настройки стёрты из этого браузера');
    onChange();
  }

  async function loadModels() {
    if (!llm) { say('Проверка подключения недоступна', true); return; }
    if (!save()) return;
    say('Загружаю список моделей…');
    try {
      const models = await llm.listModels(store.load());
      for (const m of models) {
        if (![...f.modelSel.options].some((o) => o.value === m)) f.modelSel.insertBefore(el(doc, 'option', { value: m, text: m }), f.modelSel.lastChild);
      }
      say(`Моделей: ${models.length}`);
    } catch (err) {
      say(err.userMessage ?? 'Не удалось загрузить список моделей', true);
    }
  }

  async function runTest() {
    if (!llm) { say('Проверка подключения недоступна', true); return; }
    if (!save()) return;
    const out = [];
    const step = (text) => { out.push(text); lines(out); };
    step('Проверяю подключение…');
    try {
      await llm.testConnection(store.load(), step);
    } catch (err) {
      step(`Ошибка: ${err.userMessage ?? 'проверка не удалась'}`);
      f.status.classList.add('bw-error');
    }
  }

  function open() {
    if (!dialog) build();
    fill();
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
    }
    f.base.focus();
  }

  function close() {
    if (!dialog) return;
    f.key.value = '';
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }

  return { open, close, refresh: () => { if (dialog) fill(); } };
}
