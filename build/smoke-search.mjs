// Smoke check of Pagefind search in Node (the same path as in the browser: expandQuery -> runSearch -> RRF).
// Usage:
//   node build/smoke-search.mjs query=slug1|slug2 ...   explicit cases: the query must find one of the slugs
//   node build/smoke-search.mjs [--generic]             content-independent (default without cases): the index is not empty and
//                                                       SMOKE_QUERY (if set) or an empty search (all pages) returns results
// VERBOSE=1 — print data() and sub_results keys. Exit code 2 on MISS/error.
// The index is read from OUT_DIR/pagefind (fetch is replaced by file reads).
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.mjs';
import { expandQueryDetailed } from '../site/assets/search/query-expand.js';
import { pageKey, runSearch } from '../site/assets/search/search-core.js';

const args = process.argv.slice(2);
const caseArgs = args.filter((a) => a.includes('='));
const explicitGeneric = args.includes('--generic');
const generic = explicitGeneric || caseArgs.length === 0;
if (explicitGeneric && caseArgs.length > 0) {
  console.error('smoke: --generic cannot be combined with query=slug cases; use one mode');
  process.exit(2);
}
const config = loadConfig();
const pfDir = path.join(config.outDir, 'pagefind');
const verbose = Boolean(process.env.VERBOSE);

globalThis.fetch = async (input) => {
  const u = String(input);
  const file = u.startsWith('file:') ? new URL(u) : path.join(pfDir, u.replace(/^.*pagefind\//, ''));
  const buf = await fs.readFile(file);
  return new Response(buf, { headers: { 'content-type': String(file).endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream' } });
};

const readJson = (f, dflt) => fs.readFile(path.join(config.outDir, 'assets', f), 'utf8').then(JSON.parse, () => dflt);
const vocab = (await readJson('vocab.json', { terms: [] })).terms;
const synonyms = await readJson('synonyms.json', {});

if (!(await fs.access(path.join(pfDir, 'pagefind.js')).then(() => true, () => false))) {
  console.log(`MISS no search index in ${pfDir}`);
  console.log('HINT: the site has no indexed pages; check CONTENT_DIR/EXCLUDE, or run pack with --skip-smoke / set SMOKE_QUERY');
  process.exit(2);
}
const pagefind = await import(pathToFileURL(path.join(pfDir, 'pagefind.js')).href);
await pagefind.options({ basePath: pathToFileURL(pfDir).href + '/' });

const slugOf = (url) =>
  pageKey(url).replace(/^\/?file:/, '').replace(config.outDir, '').replace(config.basePath, '').replace(/\/?(index\.html)?$/, '').replace(/^\//, '');

let failed = 0;
const report = (ok, text) => {
  if (!ok) failed += 1;
  console.log(`${ok ? 'OK  ' : 'MISS'} ${text}`);
};

if (generic) {
  const entry = JSON.parse(await fs.readFile(path.join(pfDir, 'pagefind-entry.json'), 'utf8'));
  const total = Object.values(entry.languages ?? {}).reduce((s, l) => s + (l.page_count ?? 0), 0);
  report(total > 0, `index is not empty: pages=${total}`);
  if (total === 0) {
    console.log('HINT: the index has no pages; check CONTENT_DIR/EXCLUDE, or run pack with --skip-smoke / set SMOKE_QUERY');
  } else if (process.env.SMOKE_QUERY) {
    const q = process.env.SMOKE_QUERY;
    const r = await pagefind.search(q);
    report(r.results.length > 0, `SMOKE_QUERY results=${r.results.length}`);
  } else {
    // pagefind: a null query returns all pages (filter-only search)
    const r = await pagefind.search(null);
    report(r.results.length > 0, `search(null) results=${r.results.length}`);
  }
} else {
  const cases = Object.fromEntries(caseArgs.map((a) => { const [q, e] = a.split('='); return [q, e.split('|')]; }));
  for (const [query, expected] of Object.entries(cases)) {
    const { pages, variants } = await runSearch(pagefind, expandQueryDetailed(query, { vocab, synonyms }));
    const slugs = pages.slice(0, 5).map((p) => slugOf(p.data.url));
    report(slugs.some((s) => expected.includes(s)), `"${query}" variants=[${variants.join(' | ')}] total=${pages.length} top-5: ${slugs.join(', ')}  (expected: ${expected.join(' | ')})`);
    if (verbose) {
      const d = pages[0]?.data;
      if (d) {
        console.log('    data() keys:', Object.keys(d).sort().join(', '));
        console.log('    sub_results[0] keys:', Object.keys(d.sub_results?.[0] ?? {}).sort().join(', '));
        console.log('    sub_results[0].url:', d.sub_results?.[0]?.url, 'anchor:', JSON.stringify(d.sub_results?.[0]?.anchor));
        console.log('    url:', d.url, ' excerpt:', String(d.excerpt).slice(0, 80));
      }
    }
  }
}
await pagefind.destroy?.();
process.exit(failed ? 2 : 0);
