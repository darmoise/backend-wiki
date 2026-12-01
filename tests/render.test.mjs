import test from 'node:test';
import assert from 'node:assert/strict';
import { createRenderer } from '../build/render.mjs';
import { createResolver } from '../build/links.mjs';

const pages = [
  { rel: 'Java-Core.md', slug: 'java-core' },
  { rel: "Java-What's-New.md", slug: 'java-what-s-new' },
  { rel: 'JVM-(Memory-Leak).md', slug: 'jvm-memory-leak' },
  { rel: 'sub/__PostgreSQL.md', slug: 'sub/postgresql' },
  { rel: 'Кириллица.md', slug: 'кириллица' },
];
const resolver = createResolver({
  pages,
  excludedRels: ['Secret-Prompt.md'],
  hasToc: true,
  basePath: '/backend-wiki/',
  ownWikis: ['example-owner/example-wiki', 'example-owner/other-wiki'],
});
const { render } = createRenderer({ getResolver: () => resolver });

function run(src, file = 'Home.md') {
  const warnings = [];
  const out = render(src, { file, warn: (category, line, message) => warnings.push({ category, line, message }) });
  return { ...out, warnings };
}
const href = (html) => [...html.matchAll(/<a href="([^"]*)"/g)].map((m) => m[1]);

test('headings and anchors only from tokens: # in a code block is not a heading', () => {
  const r = run('# A\n\n```bash\n# comment\n```\n\n    # indented\n\n## B\n');
  assert.deepEqual(r.headings.map((h) => [h.level, h.id]), [[1, 'a'], [2, 'b']]);
  assert.ok(!r.html.includes('id="comment"'));
});

test('GitHub anchors: Cyrillic, duplicates, punctuation', () => {
  const r = run('# Раздел\n\n# Раздел\n\n## Методы\n\n## Методы:\n\n### Auth & Authz: (v2)!\n');
  assert.deepEqual(r.headings.map((h) => h.id), ['раздел', 'раздел-1', 'методы', 'методы-1', 'auth--authz-v2']);
  assert.match(r.html, /<h1 id="раздел">/);
  assert.match(r.html, /class="header-anchor"/);
});

test('unknown tags outside code are escaped without losing text', () => {
  const r = run('Map<String, List<Order>> x и <Link> и List<String>\n');
  assert.ok(r.html.includes('Map&lt;String, List&lt;Order&gt;&gt; x'));
  assert.ok(r.html.includes('&lt;Link&gt;'));
  assert.ok(r.html.includes('List&lt;String&gt;'));
  assert.deepEqual(r.warnings.map((w) => w.category), ['unknown-html-tag', 'unknown-html-tag', 'unknown-html-tag']);
  assert.ok(r.warnings.every((w) => w.line === 1));
});

test('whitelisted tags stay tags', () => {
  const r = run('<details><summary>x</summary>y</details>\n\nтекст <b>жирный</b> и <kbd>Ctrl</kbd>\n');
  assert.ok(r.html.includes('<details><summary>x</summary>y</details>'));
  assert.ok(r.html.includes('<b>жирный</b>'));
  assert.equal(r.warnings.length, 0);
});

test('code blocks and inline code with <T> give no warnings', () => {
  const r = run('`List<T>`\n\n```java\nList<T> a = new ArrayList<T>();\n```\n');
  assert.equal(r.warnings.length, 0);
  assert.ok(r.html.includes('&lt;'));
});

test('comments, DOCTYPE, PI, CDATA are removed entirely without warnings', () => {
  const r = run('текст <!-- comment <Foo> --> ещё\n\n<!DOCTYPE html>\n\n<?php x ?>\n\n<![CDATA[ <A> ]]>\n');
  assert.equal(r.warnings.length, 0);
  assert.ok(!r.html.includes('comment'));
  assert.ok(!r.html.includes('&lt;!--'));
  assert.ok(r.html.includes('текст  ещё'));
});

test('html_block: an unknown tag is escaped, the line is in the warning', () => {
  const r = run('текст\n\n<Custom>\nвнутри\n');
  assert.ok(r.html.includes('&lt;Custom&gt;'));
  assert.equal(r.warnings[0].line, 3);
});

test('rewriting links to our own wiki', () => {
  const r = run(
    [
      '[a](https://github.com/example-owner/example-wiki/wiki/Java-Core#%D0%BF%D0%B5%D1%80%D0%B5%D0%BF%D0%BE%D0%BB%D0%BD%D0%B5%D0%BD%D0%B8%D0%B5)',
      "[b](https://github.com/example-owner/example-wiki/wiki/Java-What%27s-New#x)",
      '[c](https://github.com/example-owner/example-wiki/wiki/java-core)',
      '[d](https://github.com/example-owner/other-wiki/wiki/Java-Core)',
      '[e](https://github.com/example-owner/example-wiki/wiki/JVM-(Memory-Leak))',
      '[f](https://github.com/example-owner/example-wiki/wiki/Home)',
    ].join('\n\n'),
  );
  assert.deepEqual(href(r.html), [
    '/backend-wiki/java-core/#' + encodeURIComponent('переполнение'),
    '/backend-wiki/java-what-s-new/#x',
    '/backend-wiki/java-core/',
    '/backend-wiki/java-core/',
    '/backend-wiki/jvm-memory-leak/',
    '/backend-wiki/toc/',
  ]);
  assert.equal(r.warnings.length, 0);
});

test('foreign repositories are left alone; missing and excluded pages give warnings, the link stays', () => {
  const r = run(
    [
      '[x](https://github.com/other/repo/wiki/Java-Core)',
      '[y](https://github.com/example-owner/example-wiki/wiki/Крипто)',
      '[z](https://github.com/example-owner/example-wiki/wiki/Что-будет-если-(как-сделать)-%25task_name%25)',
      '[s](https://github.com/example-owner/example-wiki/wiki/Secret-Prompt)',
      'после',
    ].join('\n\n'),
  );
  const h = href(r.html);
  assert.equal(h[0], 'https://github.com/other/repo/wiki/Java-Core');
  assert.ok(h[1].startsWith('https://github.com/example-owner/example-wiki/wiki/'));
  assert.ok(h[2].startsWith('https://github.com/example-owner/example-wiki/wiki/'));
  assert.ok(r.html.includes('после'));
  assert.deepEqual(r.warnings.map((w) => w.category), ['broken-wiki-link', 'broken-wiki-link', 'link-to-excluded']);
});

test('relative links to .md', () => {
  const r = run('[p](./sub/__PostgreSQL.md#раздел) [q](../Java-Core.md)', 'Home.md');
  assert.equal(href(r.html)[0], '/backend-wiki/sub/postgresql/#' + encodeURIComponent('раздел'));
  assert.equal(r.warnings[0].category, 'broken-wiki-link'); // ../ goes above the root
  const r2 = run('[q](../Java-Core.md)', 'sub/__PostgreSQL.md');
  assert.equal(href(r2.html)[0], '/backend-wiki/java-core/');
});

test('a blob: image gives unloadable-image', () => {
  const r = run('![x](blob:https://imgur.com/abc)');
  assert.deepEqual(r.warnings.map((w) => w.category), ['unloadable-image']);
});

test('code: Java highlighting, unknown languages without error, tables in a wrapper', () => {
  const r = run('```java\nint x = 1;\n```\n\n```redis\nSET a 1\n```\n\n```text\nplain\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n');
  assert.ok(r.html.includes('hljs-'));
  assert.ok(r.html.includes('SET a 1'));
  assert.ok(r.html.includes('<div class="table-wrap"><table>'));
  assert.equal(r.warnings.length, 0);
});

test('heading anchor with an unknown tag as on GitHub (the tag is not part of the id)', () => {
  const r = run('### List<Future<T>> invokeAll(Collection<? extends Callable<T>> tasks)\n\n### `List<T>` код\n');
  assert.equal(r.headings[0].id, 'listfuture-invokeallcollection-extends-callable-tasks');
  assert.equal(r.headings[1].id, 'listt-код');
  assert.ok(r.html.includes('&lt;T&gt;'));
});

test('aligned columns: an align-* class instead of style (CSP)', () => {
  const r = run('| a | b | c |\n|:--|:-:|--:|\n| 1 | 2 | 3 |\n');
  assert.ok(!r.html.includes('style='));
  assert.ok(r.html.includes('<th class="align-left">a</th>'));
  assert.ok(r.html.includes('<th class="align-center">b</th>'));
  assert.ok(r.html.includes('<td class="align-right">3</td>'));
});
