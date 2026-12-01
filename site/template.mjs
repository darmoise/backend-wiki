import { escapeHtml } from '../build/html-escape.mjs';
import { encodePath } from '../build/slug.mjs';

const collator = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' });
export const byTitle = (a, b) => collator.compare(a.title, b.title) || (a.rel < b.rel ? -1 : 1);

const TOC_LIMIT = 30;

/** Navigation groups: root pages first, then directories. */
export function groupPages(pages) {
  const groups = new Map();
  for (const p of pages) {
    if (!groups.has(p.dir)) groups.set(p.dir, []);
    groups.get(p.dir).push(p);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (a === '' ? -1 : b === '' ? 1 : collator.compare(a, b)))
    .map(([dir, list]) => ({ dir, pages: list.sort(byTitle) }));
}

function renderTocTree(items) {
  const root = { children: [] };
  const stack = [{ level: 0, node: root }];
  for (const h of items) {
    const node = { ...h, children: [] };
    while (stack.length > 1 && stack[stack.length - 1].level >= h.level) stack.pop();
    stack[stack.length - 1].node.children.push(node);
    stack.push({ level: h.level, node });
  }
  return root.children;
}

function tocLink(n) {
  return `<a href="#${encodeURIComponent(n.id)}">${escapeHtml(n.title)}</a>`;
}

function tocList(nodes, collapse) {
  const li = nodes.map((n) => {
    if (!n.children.length) return `<li>${tocLink(n)}</li>`;
    if (collapse) return `<li><details><summary>${tocLink(n)}</summary>${tocList(n.children, false)}</details></li>`;
    return `<li>${tocLink(n)}${tocList(n.children, false)}</li>`;
  });
  return `<ul>${li.join('')}</ul>`;
}

/** Page TOC from h1-h3 (by tokens). With >30 entries only the top level present is visible, the rest is collapsed. */
export function renderPageToc(headings) {
  const items = headings.filter((h) => h.level <= 3 && h.id);
  if (!items.length) return '';
  const tree = renderTocTree(items);
  return `<aside class="toc" data-pagefind-ignore aria-label="Содержание страницы"><div class="toc-title">Содержание</div>${tocList(tree, items.length > TOC_LIMIT)}</aside>`;
}

function renderSidebar(ctx, currentSlug) {
  const { base, groups, hasToc } = ctx;
  const link = (href, text, current) =>
    `<a href="${href}"${current ? ' aria-current="page"' : ''}>${escapeHtml(text)}</a>`;
  const top = [
    `<li>${link(base, 'Главная', currentSlug === '')}</li>`,
    hasToc ? `<li>${link(`${base}toc/`, 'Подробное оглавление', currentSlug === 'toc')}</li>` : '',
  ].join('');
  const sections = groups
    .map((g) => {
      const items = g.pages
        .map((p) => `<li>${link(`${base}${encodePath(p.slug)}/`, p.title, p.slug === currentSlug)}</li>`)
        .join('');
      const heading = g.dir ? `<div class="nav-group">${escapeHtml(g.dir)}</div>` : '';
      return `${heading}<ul>${items}</ul>`;
    })
    .join('');
  return `<nav class="sidebar" id="sidebar" data-pagefind-ignore aria-label="Разделы"><ul class="nav-top">${top}</ul>${sections}</nav>`;
}

function renderCrumbs(ctx, page) {
  const { base } = ctx;
  const parts = [`<a href="${base}">${escapeHtml(ctx.siteTitle)}</a>`];
  if (page.dir) parts.push(`<span>${escapeHtml(page.dir)}</span>`);
  parts.push(`<span aria-current="page">${escapeHtml(page.title)}</span>`);
  return `<div class="crumbs" data-pagefind-ignore>${parts.join(' / ')}</div>`;
}

/** Search markup (no inline handlers or style). Elements are referenced by id from assets/search/search-ui.js. */
function renderSearchBox() {
  return `<div id="search" class="search" role="search" data-pagefind-ignore>
<div class="search-row">
<input id="bw-search-input" class="search-input" type="search" autocomplete="off" spellcheck="false" placeholder="Поиск (нажмите /)" aria-label="Поиск по wiki">
<button type="button" id="bw-voice-btn" class="icon-btn" aria-label="Голосовой ввод" aria-pressed="false" title="Голосовой ввод">&#127908;</button>
<select id="bw-voice-lang" class="voice-lang" aria-label="Язык голосового ввода"><option value="ru-RU">RU</option><option value="en-US">EN</option></select>
<button type="button" id="bw-ai-rephrase" class="icon-btn bw-ai-btn" disabled aria-label="ИИ: уточнить запрос" title="Настройте ИИ в разделе Настройки">ИИ</button>
<button type="button" id="bw-ai-stop" class="icon-btn bw-ai-btn" hidden aria-label="Остановить запрос к ИИ">Стоп</button>
</div>
<div id="bw-search-panel" class="search-panel" hidden>
<div id="bw-search-status" class="search-status" role="status" aria-live="polite"></div>
<ol id="bw-search-results" class="search-results"></ol>
<div class="bw-ai"><button type="button" id="bw-ai-ask" disabled title="Настройте ИИ в разделе Настройки">Спросить ИИ</button><div id="bw-ai-answer" class="bw-ai-answer" aria-live="polite"></div></div>
<p class="search-hint">Голосовой ввод: в Chrome, Edge и Safari звук распознаёт сервис производителя браузера; наш сервер аудио не получает.</p>
</div>
</div>`;
}

/**
 * Page skeleton.
 * @param {object} ctx { base, siteTitle, groups, hasToc }
 * @param {object} o { title, slug, bodyHtml, tocHtml, crumbs, indexed }
 */
export function renderLayout(ctx, o) {
  const { base } = ctx;
  const pageTitle = o.slug === '' ? ctx.siteTitle : `${o.title} — ${ctx.siteTitle}`;
  const mainAttr = o.indexed ? ' data-pagefind-body' : '';
  return `<!doctype html>
<html lang="ru" data-base="${escapeHtml(base)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(pageTitle)}</title>
${ctx.csp ? `<meta http-equiv="Content-Security-Policy" content="${escapeHtml(ctx.csp)}">\n` : ''}<script src="${base}assets/theme-init.js"></script>
<link rel="stylesheet" href="${base}assets/style.css">
<link rel="stylesheet" href="${base}assets/highlight.css">
${ctx.search ? `<script type="module" src="${base}pagefind/pagefind-highlight.js"></script>
` : ''}<script type="module" src="${base}assets/app.js"></script>
</head>
<body>
<header class="topbar" data-pagefind-ignore>
<button type="button" id="menu-toggle" class="icon-btn" aria-label="Меню" aria-controls="sidebar">&#9776;</button>
<a class="site-name" href="${base}">${escapeHtml(ctx.siteTitle)}</a>
${ctx.search ? renderSearchBox() : '<div class="search"></div>'}
${ctx.search ? '<button type="button" id="bw-ai-settings" class="icon-btn" aria-label="Настройки ИИ" title="Настройки ИИ">&#9881;</button>\n' : ''}<button type="button" id="theme-toggle" class="icon-btn" aria-label="Сменить тему">&#9680;</button>
</header>
<div class="layout">
${renderSidebar(ctx, o.slug)}
<div class="content">
${o.crumbs ?? ''}
<main${mainAttr}>
<header class="page-title"${o.indexed ? ` data-pagefind-meta="title" data-pagefind-weight="10"` : ''}>${escapeHtml(o.title)}</header>
<article class="md">
${o.bodyHtml}
</article>
</main>
</div>
${o.tocHtml ?? ''}
</div>
</body>
</html>
`;
}

export function renderPage(ctx, page, { html, headings }) {
  return renderLayout(ctx, {
    title: page.title,
    slug: page.slug,
    bodyHtml: html,
    tocHtml: renderPageToc(headings),
    crumbs: renderCrumbs(ctx, page),
    indexed: true,
  });
}

export function renderToc(ctx, home, { html, headings }) {
  return renderLayout(ctx, {
    title: home.title,
    slug: 'toc',
    bodyHtml: html,
    tocHtml: renderPageToc(headings),
    crumbs: renderCrumbs(ctx, { ...home, dir: '' }),
    indexed: false,
  });
}

export function renderIndex(ctx, pages) {
  const { base, hasToc } = ctx;
  const sections = ctx.groups
    .map((g) => {
      const items = g.pages
        .map((p) => `<li><a href="${base}${encodePath(p.slug)}/">${escapeHtml(p.title)}</a></li>`)
        .join('');
      return `<section class="index-group">${g.dir ? `<h2>${escapeHtml(g.dir)}</h2>` : '<h2>Разделы</h2>'}<ul class="index-list">${items}</ul></section>`;
    })
    .join('\n');
  const tocLinkHtml = hasToc ? `<p><a href="${base}toc/">Подробное оглавление</a></p>` : '';
  const body = pages.length
    ? `${tocLinkHtml}${sections}`
    : `${tocLinkHtml}<p>Страниц пока нет: в каталоге с контентом не найдено ни одного .md файла.</p>`;
  return renderLayout(ctx, { title: ctx.siteTitle, slug: '', bodyHtml: body, indexed: false });
}

export function render404(ctx) {
  const body = `<p>Такой страницы нет. Воспользуйтесь поиском сверху или откройте <a href="${ctx.base}">главную</a>.</p>`;
  return renderLayout(ctx, { title: 'Страница не найдена', slug: '404', bodyHtml: body, indexed: false });
}
