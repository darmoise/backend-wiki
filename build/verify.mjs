import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.mjs';
import { listMarkdown, makeExcluder } from './discover.mjs';
import { pageSlug } from './slug.mjs';

/** Files that must be present in dist/assets (extended as modules appear). */
export const REQUIRED_ASSETS = ['app.js', 'theme-init.js', 'style.css', 'highlight.css', 'vocab.json', 'synonyms.json', 'search/translit.js', 'search/query-expand.js', 'search/search-core.js', 'search/search-ui.js', 'search/voice.js', 'ai/settings-store.js', 'ai/settings-ui.js', 'ai/sse.js', 'ai/llm-errors.js', 'ai/llm-client.js', 'ai/prompts.js', 'ai/section-text.js', 'ai/safe-markdown.js', 'ai/assistant-ui.js'];

/** Detector of API-key-like strings (no g flag: used with .test()). */
const KEY_LIKE = /\bsk-[A-Za-z0-9_-]{20,}|\b[a-z0-9]{2,6}_sk_[A-Za-z0-9]{16,}/;

async function htmlFiles(dir, out = [], ext = '.html') {
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await htmlFiles(p, out, ext);
    else if (e.name.endsWith(ext)) out.push(p);
  }
  return out;
}

// HTML security checks (CSP compatibility): no inline scripts, external scripts/styles, style=, on*=, javascript:.
const RULES = [
  [/<script(?![^>]*\ssrc\s*=)[^>]*>/i, 'inline script'],
  [/<script[^>]*\ssrc\s*=\s*["']?(?:https?:)?\/\//i, 'external script'],
  [/<link[^>]*\shref\s*=\s*["']?(?:https?:)?\/\//i, 'external <link> (CDN/fonts)'],
  [/<style[\s>]/i, '<style> tag'],
  [/<[a-z][^>]*\sstyle\s*=/i, 'style= attribute'],
  [/<[a-z][^>]*\son[a-z]+\s*=/i, 'on*= handler'],
  [/<a[^>]*\shref\s*=\s*["']?\s*javascript:/i, 'href=javascript:'],
];


/** dist directories that are not content pages. */

async function pageDirs(dir, serviceDirs, rel = '') {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (!rel && serviceDirs.has(e.name)) continue;
    if (!e.isDirectory()) continue;
    const abs = path.join(dir, e.name);
    const hasIndex = await fs.access(path.join(abs, 'index.html')).then(() => true, () => false);
    if (hasIndex) out.push(r);
    out.push(...(await pageDirs(abs, serviceDirs, r)));
  }
  return out;
}

/**
 * Cross-check of dist against the real .md list (independent walk of the content directory):
 * (N_md - excluded - Home.md) + home + 404 + /toc/ (if Home.md exists).
 */
export async function verifyDist(config) {
  const problems = [];
  const all = await listMarkdown(config.contentDir, { skipDirs: [config.outDir, ...(config.siteRoot !== config.contentDir ? [config.siteRoot] : [])] });
  const isExcluded = makeExcluder(config.exclude);
  const kept = all.filter((r) => !isExcluded(r));
  const hasHome = kept.includes('Home.md');
  const expectedContent = kept.length - (hasHome ? 1 : 0);
  const expectedTotal = expectedContent + 1 + 1 + (hasHome ? 1 : 0);

  // /toc/ is a service directory only if Home.md exists (otherwise the 'toc' slug is available to pages).
  const dirs = await pageDirs(config.outDir, new Set(['assets', 'pagefind', ...(hasHome ? ['toc'] : [])]));
  const exists = (p) => fs.access(path.join(config.outDir, p)).then(() => true, () => false);
  const has = { index: await exists('index.html'), notFound: await exists('404.html'), toc: await exists('toc/index.html') };
  if (!has.index) problems.push('index.html is missing');
  if (!has.notFound) problems.push('404.html is missing');
  if (hasHome && !has.toc) problems.push('Home.md exists but /toc/ is missing');
  if (dirs.length !== expectedContent) problems.push(`content pages in dist: ${dirs.length}, expected: ${expectedContent}`);

  for (const file of await htmlFiles(config.outDir)) {
    const html = await fs.readFile(file, 'utf8');
    for (const [re, what] of RULES) {
      if (re.test(html)) problems.push(`${path.relative(config.outDir, file)}: ${what}`);
    }
  }
  // The build must contain no API-key-like strings (protection against accidentally committing a key into code/tests).
  for (const ext of ['.html', '.js', '.json']) {
    for (const file of await htmlFiles(path.join(config.outDir), [], ext)) {
      if (file.includes(`${path.sep}pagefind${path.sep}`)) continue;
      if (KEY_LIKE.test(await fs.readFile(file, 'utf8'))) problems.push(`${path.relative(config.outDir, file)}: string that looks like an API key`);
    }
  }
  for (const a of REQUIRED_ASSETS) {
    if (!(await exists(`assets/${a}`))) problems.push(`assets/${a} is missing`);
  }
  // Excluded pages must not be in dist.
  for (const rel of all.filter((r) => isExcluded(r))) {
    if (await exists(`${pageSlug(rel)}/index.html`)) problems.push(`excluded page is published: ${rel}`);
  }

  let indexed = null;
  if (config.pagefind && expectedContent > 0) {
    try {
      const entry = JSON.parse(await fs.readFile(path.join(config.outDir, 'pagefind', 'pagefind-entry.json'), 'utf8'));
      indexed = Object.values(entry.languages ?? {}).reduce((s, l) => s + (l.page_count ?? 0), 0);
      if (indexed !== expectedContent) problems.push(`pages in the pagefind index: ${indexed}, expected: ${expectedContent}`);
    } catch (err) {
      problems.push(`could not read pagefind-entry.json: ${err.message}`);
    }
  }
  return {
    ok: problems.length === 0,
    problems,
    numbers: { mdTotal: all.length, excluded: all.length - kept.length, hasHome, expectedContent, expectedTotal, distContentPages: dirs.length, indexed },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = loadConfig();
  const r = await verifyDist(config);
  const n = r.numbers;
  console.log(
    `N_md=${n.mdTotal}, excluded=${n.excluded}, Home.md=${n.hasHome ? 'yes' : 'no'} -> expected content pages ${n.expectedContent}, total ${n.expectedTotal}; in dist: ${n.distContentPages}; in index: ${n.indexed ?? 'n/a'}`,
  );
  if (!r.ok) {
    console.error('verify: ERROR\n - ' + r.problems.join('\n - '));
    process.exit(1);
  }
  console.log('verify: OK');
}
