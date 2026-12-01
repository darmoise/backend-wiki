import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { buildFixture, tmpDir, warningsOf } from './helpers.mjs';
import { assertSafeOutDir, build } from '../build/build.mjs';
import { verifyDist } from '../build/verify.mjs';
import { DEFAULT_EXCLUDE, loadConfig, userExcludeCount } from '../build/config.mjs';
import { createRenderer } from '../build/render.mjs';
import { renderPageToc } from '../site/template.mjs';

const exists = (p) => fs.access(p).then(() => true, () => false);

test('fixture build: pages, title, service files, base path', async () => {
  const { config, report, read } = await buildFixture();
  assert.ok(await exists(path.join(config.outDir, 'index.html')));
  assert.ok(await exists(path.join(config.outDir, '404.html')));
  assert.ok(await exists(path.join(config.outDir, 'toc', 'index.html')));
  assert.ok(await exists(path.join(config.outDir, 'assets', 'app.js')));
  assert.ok(!(await exists(path.join(config.outDir, 'build-report.json'))), 'the report is not published');
  assert.ok(await exists(config.reportFile));
  assert.ok(await exists(path.join(config.outDir, 'sub', 'postgresql', 'index.html')));
  assert.ok(await exists(path.join(config.outDir, 'кириллица-тест', 'index.html')));
  assert.match(await read('jvm-memory-leak/index.html'), /<title>JVM \(Memory Leak\) — Wiki<\/title>/);
  assert.match(await read('sub/postgresql/index.html'), /data-pagefind-meta="title"[^>]*>PostgreSQL/);
  const java = await read('java-core/index.html');
  assert.match(java, /<html lang="ru"/);
  assert.match(java, /<main data-pagefind-body>/);
  assert.match(java, /href="\/backend-wiki\/assets\/style\.css"/);
  assert.ok(!/(href|src)="\/(?!backend-wiki\/)[^/"]/.test(java), 'absolute URLs without the base path');
  assert.equal(report.mdTotal, 15);
  assert.equal(report.contentPages, 14); // without Home.md
});

test('title does not depend on content: files without H1, with a blank first line, empty', async () => {
  const { read, report } = await buildFixture();
  for (const [slug, title] of [['no-h1', 'No H1'], ['blank-first-line', 'Blank First Line'], ['empty', 'Empty']]) {
    assert.match(await read(`${slug}/index.html`), new RegExp(`data-pagefind-meta="title"[^>]*>${title}`));
  }
  assert.equal(warningsOf(report, 'empty-page').length, 1);
});

test('# inside a code fence does not get into the TOC and anchors', async () => {
  const { read } = await buildFixture();
  const html = await read('fence/index.html');
  assert.ok(!html.includes('id="это-комментарий'));
  const toc = html.match(/<aside class="toc"[\s\S]*?<\/aside>/)[0];
  assert.ok(toc.includes('Real') && toc.includes('After'));
  assert.ok(!toc.includes('комментарий') && !toc.includes('indented'));
});

test('slug collisions: suffix and warning, the build does not fail', async () => {
  const { report, read } = await buildFixture();
  assert.equal(warningsOf(report, 'slug-collision').length, 1);
  assert.match(await read('a-b/index.html'), /Collision A/);
  assert.match(await read('a-b-2/index.html'), /Collision B/);
});

test('/toc/ from Home.md: internal and external links, brackets do not break the layout', async () => {
  const { read, report } = await buildFixture();
  const toc = await read('toc/index.html');
  assert.ok(toc.includes('href="/backend-wiki/java-core/#'));
  assert.ok(toc.includes('href="/backend-wiki/java-what-s-new/#x"'));
  assert.ok(toc.includes('href="https://github.com/other/repo/wiki/Java-Core"'));
  assert.ok(toc.includes('href="/backend-wiki/jvm-memory-leak/"'));
  assert.ok(!toc.includes('data-pagefind-body'), '/toc/ is not indexed');
  assert.equal(warningsOf(report, 'broken-wiki-link').length, 2);
  assert.equal(warningsOf(report, 'link-to-excluded').length, 0);
  const index = await read('index.html');
  assert.ok(index.includes('href="/backend-wiki/toc/"'));
});

test('EXCLUDE: excluded files do not get into dist, links stay external', async () => {
  const { config, report, read } = await buildFixture({ env: { EXCLUDE: 'Secret-*.md, sub/**' } });
  assert.ok(!(await exists(path.join(config.outDir, 'secret-prompt'))));
  assert.ok(!(await exists(path.join(config.outDir, 'sub'))));
  assert.deepEqual(report.excluded.sort(), ['Secret-Prompt.md', 'sub/__PostgreSQL.md']);
  assert.equal(warningsOf(report, 'link-to-excluded').length, 2); // Secret-Prompt and a relative one to sub/__PostgreSQL.md
  assert.ok(!(await read('index.html')).includes('secret'));
  assert.ok((await verifyDist(config)).ok);
});

test('empty EXCLUDE: only service directories are excluded', async () => {
  const { report } = await buildFixture({
    env: { EXCLUDE: '' },
    prepare: async (dir) => {
      for (const d of ['node_modules/x', '.git', '.github/y', '.idea', 'dist', 'site-generator/tests']) {
        await fs.mkdir(path.join(dir, d), { recursive: true });
        await fs.writeFile(path.join(dir, d, 'junk.md'), '# junk\n');
      }
    },
  });
  assert.equal(report.excluded.length, 0);
  assert.equal(report.mdTotal, 15);
});

test('default EXCLUDE: only service globs, no user patterns', () => {
  for (const p of ['site-generator/**', 'node_modules/**', '.git/**', '.github/**', '.idea/**', 'dist/**']) {
    assert.ok(DEFAULT_EXCLUDE.includes(p), p);
  }
  assert.equal(DEFAULT_EXCLUDE.length, 6);
  const c = loadConfig({ CONTENT_DIR: '.' }, '/x');
  assert.equal(userExcludeCount(c), 0);
  assert.deepEqual(loadConfig({ CONTENT_DIR: '.', EXCLUDE: '' }, '/x').exclude, []);
  assert.equal(userExcludeCount(loadConfig({ CONTENT_DIR: '.', EXCLUDE: 'a/**, b.md' }, '/x')), 2);
  assert.deepEqual(loadConfig({}, '/x').ownWikis, []);
  assert.equal(loadConfig({}, '/x').siteTitle, 'Wiki');
});

test('build: EXCLUDE empty -> warning, the build does not fail', async () => {
  const logs = [];
  const { report } = await buildFixture({ env: { EXCLUDE: '' }, log: (m) => logs.push(m) });
  assert.ok(logs.includes('WARNING: EXCLUDE is empty: all pages will be published'));
  assert.ok(logs.includes('EXCLUDE: 0 pattern(s)'));
  assert.equal(report.excludedCount, 0);
  assert.equal(report.contentPages, 14);
});

test('build: EXCLUDE set -> only the pattern count is printed, no warning, patterns are not logged', async () => {
  const logs = [];
  const { report } = await buildFixture({ env: { EXCLUDE: 'Secret-*.md' }, log: (m) => logs.push(m) });
  assert.ok(logs.includes('EXCLUDE: 1 pattern(s)'));
  assert.ok(!logs.some((l) => l.includes('EXCLUDE is empty')));
  assert.ok(!logs.some((l) => l.includes('Secret-*')));
  assert.equal(report.excludedCount, 1);
  assert.deepEqual(report.excluded, ['Secret-Prompt.md']);
  assert.equal(report.excludePatternCount, 1);
  assert.ok(!JSON.stringify(report).includes('Secret-*'));
});

test('build: OWN_WIKIS empty and wiki links present -> warning with a number; OWN_WIKIS set -> none', async () => {
  const logs = [];
  const { report } = await buildFixture({ env: { OWN_WIKIS: '' }, log: (m) => logs.push(m) });
  const w = logs.find((l) => l.startsWith('WARNING: OWN_WIKIS is empty but '));
  assert.ok(w, logs.join('\n'));
  const n = Number(w.match(/but (\d+) GitHub wiki links/)[1]);
  assert.ok(n > 0);
  assert.equal(report.externalWikiLinks, n);
  assert.ok(!w.includes('example-owner'), 'owners are not listed');
  assert.equal(report.contentPages, 14);

  const logs2 = [];
  await buildFixture({ log: (m) => logs2.push(m) });
  assert.ok(!logs2.some((l) => l.includes('OWN_WIKIS is empty')));
});

test('auto-discovery of a new file and subdirectory, file removal', async () => {
  const first = await buildFixture();
  const before = first.report.contentPages;
  const second = await buildFixture({
    prepare: async (dir) => {
      await fs.mkdir(path.join(dir, 'новый-раздел', 'глубже'), { recursive: true });
      await fs.writeFile(path.join(dir, 'новый-раздел', 'глубже', 'Новая-Страница.md'), '# H\n\nуникальноеслово\n');
      await fs.rm(path.join(dir, 'Empty.md'));
    },
  });
  assert.equal(second.report.contentPages, before);
  assert.ok(await exists(path.join(second.config.outDir, 'новый-раздел', 'глубже', 'новая-страница', 'index.html')));
  assert.ok(!(await exists(path.join(second.config.outDir, 'empty'))));
  const index = await second.read('index.html');
  assert.ok(index.includes('Новая Страница') && index.includes('новый-раздел'));
  assert.ok((await verifyDist(second.config)).ok);
});

test('no Home.md: no /toc/, not an error; an empty directory too', async () => {
  const noHome = await buildFixture({ prepare: (dir) => fs.rm(path.join(dir, 'Home.md')) });
  assert.ok(!(await exists(path.join(noHome.config.outDir, 'toc'))));
  assert.ok(!(await noHome.read('index.html')).includes('/toc/'));
  assert.ok((await verifyDist(noHome.config)).ok);
  const empty = await buildFixture({ copy: false });
  assert.equal(empty.report.contentPages, 0);
  assert.ok((await empty.read('index.html')).includes('Страниц пока нет'));
  assert.ok((await verifyDist(empty.config)).ok);
});

test('verifyDist finds discrepancies', async () => {
  const { config } = await buildFixture();
  await fs.rm(path.join(config.outDir, 'кириллица-тест'), { force: true, recursive: true });
  await fs.rm(path.join(config.outDir, 'java-core'), { recursive: true });
  const r = await verifyDist(config);
  assert.equal(r.ok, false);
  assert.match(r.problems.join('\n'), /content pages/);
});

test('source .md files are not modified by the build', async () => {
  const { contentDir } = await buildFixture({
    prepare: async (dir) => {
      globalThis.__before = await fs.readFile(path.join(dir, 'Home.md'), 'utf8');
    },
  });
  assert.equal(await fs.readFile(path.join(contentDir, 'Home.md'), 'utf8'), globalThis.__before);
});

test('page TOC: more than 30 entries collapse nested levels', () => {
  const headings = [];
  for (let i = 0; i < 12; i += 1) {
    headings.push({ level: 1, id: `a${i}`, title: `A${i}` }, { level: 2, id: `b${i}`, title: `B${i}` }, { level: 3, id: `c${i}`, title: `C${i}` });
  }
  assert.ok(renderPageToc(headings).includes('<details>'));
  assert.ok(!renderPageToc(headings.slice(0, 9)).includes('<details>'));
  // without H1 the nearest level present is treated as the top one
  const noH1 = renderPageToc([{ level: 2, id: 'x', title: 'X' }, { level: 3, id: 'y', title: 'Y' }]);
  assert.match(noH1, /<ul><li><a href="#x">X<\/a><ul><li><a href="#y">Y/);
  assert.equal(renderPageToc([{ level: 4, id: 'z', title: 'Z' }]), '');
});

test('OUT_DIR: unsafe values are rejected before deletion', async () => {
  const root = await tmpDir();
  const content = path.join(root, 'content');
  await fs.mkdir(path.join(content, 'out'), { recursive: true });
  await fs.writeFile(path.join(content, 'A.md'), '# a\n');
  const mk = (outDir, contentDir = content) => loadConfig({ CONTENT_DIR: contentDir, OUT_DIR: outDir, PAGEFIND: '0', REPORT_FILE: path.join(root, 'report.json') }, root);
  await assert.rejects(build(mk(content), { log: () => {} }), /it equals CONTENT_DIR/);
  await assert.rejects(build(mk(root), { log: () => {} }), /CONTENT_DIR is inside OUT_DIR/);
  await assert.rejects(assertSafeOutDir(mk(path.parse(root).root)), /filesystem root/);
  // a foreign non-empty directory is not deleted
  await fs.writeFile(path.join(content, 'out', 'keep.md'), '# keep\n');
  await assert.rejects(build(mk(path.join(content, 'out')), { log: () => {} }), /not created by this build/);
  assert.ok(await exists(path.join(content, 'out', 'keep.md')));
  assert.ok(await exists(path.join(content, 'A.md')));
  // our own dist is rebuilt
  const own = mk(path.join(root, 'dist'));
  await build(own, { log: () => {} });
  await build(own, { log: () => {} });
});

test('BASE_PATH is validated', () => {
  assert.equal(loadConfig({ BASE_PATH: 'wiki' }, '/x').basePath, '/wiki/');
  assert.throws(() => loadConfig({ BASE_PATH: '/a b/' }, '/x'), /BASE_PATH/);
  assert.throws(() => loadConfig({ BASE_PATH: '/"><x/' }, '/x'), /BASE_PATH/);
});

test('service directories in the content do not land inside dist assets/pagefind', async () => {
  const { report, config, read } = await buildFixture({
    prepare: async (dir) => {
      await fs.mkdir(path.join(dir, 'Assets'), { recursive: true });
      await fs.writeFile(path.join(dir, 'Assets', 'Logo.md'), '# l\n');
      await fs.writeFile(path.join(dir, 'Pagefind.md'), '# p\n');
    },
  });
  assert.ok(await exists(path.join(config.outDir, 'assets-2', 'logo', 'index.html')));
  assert.ok(await exists(path.join(config.outDir, 'pagefind-2', 'index.html')));
  assert.ok(await exists(path.join(config.outDir, 'assets', 'app.js')));
  assert.equal(warningsOf(report, 'slug-collision').length, 3);
  assert.ok((await verifyDist(config)).ok);
  assert.ok((await read('index.html')).includes('/backend-wiki/assets-2/logo/'));
});

test('without Home.md a page with the slug toc is allowed and passes verify', async () => {
  const { config } = await buildFixture({
    prepare: async (dir) => {
      await fs.rm(path.join(dir, 'Home.md'));
      await fs.writeFile(path.join(dir, 'Toc.md'), '# t\n');
    },
  });
  assert.ok(await exists(path.join(config.outDir, 'toc', 'index.html')));
  assert.ok((await verifyDist(config)).ok);
});

test('Pagefind off: no search; on: the search field and the highlight module script', async () => {
  const off = await buildFixture();
  assert.ok(!(await off.read('java-core/index.html')).includes('pagefind/'));
  assert.ok(!(await off.read('java-core/index.html')).includes('id="search"'));
  const on = await buildFixture({ env: { PAGEFIND: '1' } });
  const html = await on.read('java-core/index.html');
  assert.ok(html.includes('<script type="module" src="/backend-wiki/pagefind/pagefind-highlight.js"></script>'));
  assert.ok(html.includes('<script type="module" src="/backend-wiki/assets/app.js"></script>'));
  assert.ok(!html.includes('pagefind-ui'));
  assert.ok(html.includes('id="search"') && html.includes('role="search"') && html.includes('id="bw-search-input"'));
  assert.ok(html.includes('id="bw-search-status"') && html.includes('aria-live="polite"'));
});

test('config defaults: CONTENT_DIR=../wiki relative to cwd, BASE_PATH=/', () => {
  const c = loadConfig({}, '/srv/backend-wiki/app');
  assert.equal(c.contentDir, '/srv/backend-wiki/wiki');
  assert.equal(c.basePath, '/');
  assert.equal(loadConfig({ BASE_PATH: 'wiki' }, '/x').basePath, '/wiki/');
  assert.throws(() => loadConfig({ BASE_PATH: '/a b/' }, '/x'), /BASE_PATH/);
  assert.ok(c.exclude.includes('site-generator/**'));
});

test('dist/site-generator in content subdirectories are not dropped (root only)', async () => {
  const { report } = await buildFixture({
    env: { EXCLUDE: '' },
    prepare: async (dir) => {
      await fs.mkdir(path.join(dir, 'sub', 'dist'), { recursive: true });
      await fs.writeFile(path.join(dir, 'sub', 'dist', 'Nested.md'), '# n\n');
    },
  });
  assert.equal(report.mdTotal, 16);
});

test('verify catches an API-key-like string in dist', async () => {
  const { config } = await buildFixture({ env: { PAGEFIND: '0' } });
  assert.ok((await verifyDist(config)).ok);
  await fs.writeFile(path.join(config.outDir, 'assets', 'leak.js'), "const k = 'sk-TESTKEYLEAK0123456789abcdef';");
  const r = await verifyDist(config);
  assert.ok(!r.ok && r.problems.some((p) => p.includes('API key')));
});

test('dist has no names of excluded files, absolute paths or build-report.json', async () => {
  const { config, contentDir, root } = await buildFixture();
  const files = [];
  const walk = async (d) => { for (const e of await fs.readdir(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) await walk(p); else files.push(p); } };
  await walk(config.outDir);
  assert.ok(!files.some((f) => f.endsWith('build-report.json')));
  const secrets = ['Secret-Prompt', contentDir, root];
  for (const f of files) {
    const text = await fs.readFile(f, 'utf8').catch(() => '');
    for (const s of secrets) assert.ok(!text.includes(s), `${path.relative(config.outDir, f)} contains ${s}`);
  }
});
