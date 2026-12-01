import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig, userExcludeCount } from './config.mjs';
import { buildCsp } from './csp.mjs';
import { discover } from './discover.mjs';
import { createResolver } from './links.mjs';
import { createRenderer } from './render.mjs';
import { buildVocab, loadSynonyms } from './vocab.mjs';
import { groupPages, render404, renderIndex, renderPage, renderToc } from '../site/template.mjs';

export const WARNING_CATEGORIES = [
  'broken-wiki-link',
  'link-to-excluded',
  'unknown-html-tag',
  'unsafe-html',
  'slug-collision',
  'unloadable-image',
  'empty-page',
  'read-error',
];

export async function dirSize(dir) {
  let total = 0;
  let entries = [];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    total += e.isDirectory() ? await dirSize(p) : (await fs.stat(p)).size;
  }
  return total;
}

const BUILD_MARKER = '.wiki-site-build';

const isInside = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

/** Protection against deleting foreign data: outDir must not equal/contain the content or site directories; a foreign non-empty directory is left untouched. */
export async function assertSafeOutDir(config) {
  const out = path.resolve(config.outDir);
  const content = path.resolve(config.contentDir);
  const site = path.resolve(config.siteRoot);
  const fail = (why) => {
    throw new Error(`OUT_DIR (${out}) is unsafe: ${why}. Build stopped before deleting the directory.`);
  };
  if (out === path.parse(out).root) fail('it is the filesystem root');
  if (out === content) fail('it equals CONTENT_DIR');
  if (isInside(content, out)) fail('CONTENT_DIR is inside OUT_DIR');
  if (out === site || isInside(site, out)) fail('it equals the site directory or contains it');
  const entries = await fs.readdir(out).catch(() => null);
  if (entries && entries.length > 0 && !entries.includes(BUILD_MARKER)) {
    fail(`directory is not empty and was not created by this build (no ${BUILD_MARKER}); delete it manually or choose another OUT_DIR`);
  }
}

async function writeFile(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, data);
}

async function runPagefind(config, warnings, log) {
  const pagefind = await import('pagefind');
  const { index, errors: createErrors } = await pagefind.createIndex({ forceLanguage: 'ru' });
  if (!index) throw new Error(`pagefind createIndex failed: ${createErrors.join('; ')}`);
  const added = await index.addDirectory({ path: config.outDir });
  if (added.errors?.length) throw new Error(`pagefind addDirectory: ${added.errors.join('; ')}`);
  const written = await index.writeFiles({ outputPath: path.join(config.outDir, 'pagefind') });
  if (written.errors?.length) throw new Error(`pagefind writeFiles: ${written.errors.join('; ')}`);
  await pagefind.close();
  log(`pagefind: pages indexed: ${added.page_count}`);
  return added.page_count;
}

/**
 * Site build. Content is read-only.
 * @param {ReturnType<typeof loadConfig>} config
 */
export async function build(config, { log = console.log } = {}) {
  const warnings = [];
  const warn = (category, file, line, message) => warnings.push({ category, file, line, message });

  await fs.access(config.contentDir).catch(() => {
    throw new Error(`CONTENT_DIR not found: ${config.contentDir}`);
  });

  // Only the NUMBER of patterns is printed (never the patterns themselves: variables may be public in CI logs).
  const excludePatterns = userExcludeCount(config);
  log(`EXCLUDE: ${excludePatterns} pattern(s)`);
  if (excludePatterns === 0) log('WARNING: EXCLUDE is empty: all pages will be published');

  const { mdTotal, pages, excluded, home } = await discover(config, warn);
  const hasToc = Boolean(home);

  const resolver = createResolver({
    pages,
    excludedRels: excluded,
    hasToc,
    basePath: config.basePath,
    ownWikis: config.ownWikis,
  });
  const { render } = createRenderer({ getResolver: () => resolver });

  await assertSafeOutDir(config);
  await fs.rm(config.outDir, { recursive: true, force: true });
  await fs.mkdir(config.outDir, { recursive: true });
  await fs.writeFile(path.join(config.outDir, BUILD_MARKER), '');

  const groups = groupPages(pages);
  const ctx = {
    base: config.basePath,
    siteTitle: config.siteTitle,
    groups,
    hasToc,
    search: config.pagefind && pages.length > 0,
    csp: buildCsp({ meta: true }),
  };

  const renderFile = async (item) => {
    let source;
    try {
      source = (await fs.readFile(item.abs, 'utf8')).replace(/^﻿/, '');
    } catch (err) {
      warn('read-error', item.rel, 0, String(err.message ?? err));
      source = '';
    }
    if (!source.trim()) warn('empty-page', item.rel, 0, 'file is empty');
    const env = { file: item.rel, warn: (cat, line, msg) => warn(cat, item.rel, line, msg) };
    return { ...render(source, env), source };
  };

  const synonyms = await loadSynonyms(path.join(config.siteRoot, 'config', 'synonyms.json'));
  const vocabPages = [];
  for (const page of pages) {
    const rendered = await renderFile(page);
    vocabPages.push({ source: rendered.source, title: page.title, headings: rendered.headings });
    await writeFile(path.join(config.outDir, ...page.slug.split('/'), 'index.html'), renderPage(ctx, page, rendered));
  }
  if (home) {
    const rendered = await renderFile(home);
    await writeFile(path.join(config.outDir, 'toc', 'index.html'), renderToc(ctx, home, rendered));
  }
  await writeFile(path.join(config.outDir, 'index.html'), renderIndex(ctx, pages));
  await writeFile(path.join(config.outDir, '404.html'), render404(ctx));
  await fs.cp(path.join(config.siteRoot, 'site', 'assets'), path.join(config.outDir, 'assets'), { recursive: true });
  // Vocabulary only from published pages (excluded ones do not get here).
  const vocab = buildVocab(vocabPages);
  await writeFile(path.join(config.outDir, 'assets', 'vocab.json'), JSON.stringify({ v: 1, terms: vocab }));
  await writeFile(path.join(config.outDir, 'assets', 'synonyms.json'), JSON.stringify(synonyms));

  let indexedPages = null;
  if (config.pagefind) {
    if (pages.length === 0) {
      log('pagefind: no pages, indexing skipped');
    } else {
      indexedPages = await runPagefind(config, warnings, log);
    }
  }

  const externalWikiLinks = resolver.stats.externalWikiLinks;
  if (config.ownWikis.length === 0 && externalWikiLinks > 0) {
    log(`WARNING: OWN_WIKIS is empty but ${externalWikiLinks} GitHub wiki links were found; they will be treated as external. Set OWN_WIKIS=owner/repo[,owner/repo].`);
  }

  const counts = Object.fromEntries(WARNING_CATEGORIES.map((c) => [c, 0]));
  for (const w of warnings) counts[w.category] = (counts[w.category] ?? 0) + 1;

  const report = {
    contentDir: config.contentDir,
    basePath: config.basePath,
    mdTotal,
    excludedCount: excluded.length,
    excludePatternCount: excludePatterns,
    externalWikiLinks,
    excluded,
    contentPages: pages.length,
    hasToc,
    totalHtmlPages: pages.length + 1 + 1 + (hasToc ? 1 : 0),
    indexedPages,
    vocabTerms: vocab.length,
    sizes: {
      distBytes: await dirSize(config.outDir),
      pagefindBytes: await dirSize(path.join(config.outDir, 'pagefind')),
    },
    warningCounts: counts,
    warnings,
  };
  await writeFile(config.reportFile, JSON.stringify(report, null, 2)); // outside outDir: the report contains excluded files and paths
  report.sizes.distBytes = await dirSize(config.outDir);
  return report;
}

const kb = (n) => `${(n / 1024).toFixed(1)} KiB`;

export function printReport(report, log = console.log) {
  const inActions = process.env.GITHUB_ACTIONS === 'true';
  log('--- Build report ---');
  log(`md files found: ${report.mdTotal}, excluded: ${report.excludedCount}`);
  log(`content pages: ${report.contentPages}, total html pages: ${report.totalHtmlPages} (content + home + 404${report.hasToc ? ' + /toc/' : ''})`);
  log(`dist: ${kb(report.sizes.distBytes)}, pagefind index: ${kb(report.sizes.pagefindBytes)}`);
  log('warnings:');
  for (const [cat, n] of Object.entries(report.warningCounts)) log(`  ${cat}: ${n}`);
  if (report.warnings.length) {
    log('::group::Warning details');
    for (const w of report.warnings) log(`[${w.category}] ${w.file}${w.line ? `:${w.line}` : ''} ${w.message}`);
    log('::endgroup::');
  }
  if (inActions) {
    for (const [cat, n] of Object.entries(report.warningCounts)) {
      if (n > 0) log(`::warning title=wiki-site ${cat}::${n} warnings of category ${cat} (see details in the build log)`);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = loadConfig();
  console.log(`CONTENT_DIR=${config.contentDir}\nBASE_PATH=${config.basePath}`);
  build(config)
    .then((r) => printReport(r))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
