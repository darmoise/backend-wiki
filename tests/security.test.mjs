import test from 'node:test';
import assert from 'node:assert/strict';
import { createRenderer } from '../build/render.mjs';
import { createResolver } from '../build/links.mjs';
import { sanitizeHtml, decodeEntities, RESERVED_IDS } from '../build/sanitize.mjs';
import { buildCsp } from '../build/csp.mjs';
import { buildFixture } from './helpers.mjs';

const resolver = createResolver({ pages: [], excludedRels: [], hasToc: false, basePath: '/', ownWikis: [] });
const { render } = createRenderer({ getResolver: () => resolver });
function run(src) {
  const warnings = [];
  const out = render(src, { file: 'T.md', warn: (category, line, message) => warnings.push({ category, line, message }) });
  return { ...out, warnings };
}

/** Live tags of the output: [{name, attrs:{}}] (a rough parse of the already normalized sanitizer output). */
function liveTags(html) {
  return [...html.matchAll(/<([a-z][a-z0-9-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*>/g)].map((m) => ({
    name: m[1],
    attrs: Object.fromEntries([...m[2].matchAll(/([\w:-]+)(?:="([^"]*)")?/g)].map((a) => [a[1], a[2] ?? ''])),
  }));
}
const hasLive = (html, name) => liveTags(html).some((t) => t.name === name);
const attrNames = (html) => liveTags(html).flatMap((t) => Object.keys(t.attrs));

test('<img/src=x/onerror=alert(1)> inside a div block: no onerror attribute', () => {
  const r = run('<div>\n<img/src=x/onerror=alert(1)>\n</div>\n');
  assert.ok(!attrNames(r.html).includes('onerror'));
  assert.ok(!/<img[^>]*\sonerror\s*=/.test(r.html));
});

test('an unclosed <img src=x onerror=a is escaped', () => {
  const out = sanitizeHtml('<div>\n<img src=x onerror=a\n</div>');
  assert.ok(out.includes('&lt;img src=x onerror=a'));
  assert.ok(!/<img/.test(out));
  const r = run('<div>\n<img src=x onerror=a\n</div>\n');
  assert.ok(!hasLive(r.html, 'img'));
});

test('attributes in backticks and mixed quotes are parsed and normalized', () => {
  const out = sanitizeHtml('<img src=`https://a.example/x.png` alt=\'a "b"\' onerror=`alert(1)`>');
  assert.equal(out, '<img src="https://a.example/x.png" alt="a &quot;b&quot;">');
  assert.equal(sanitizeHtml('<a href=`javascript:alert(1)`>x</a>'), '<a>x</a>');
});

test('javascript: with all obfuscations is removed', () => {
  const cases = [
    '<a href="javascript&#58;alert(1)">x</a>',
    '<a href="java&#x09;script:alert(1)">x</a>',
    '<a href="java&Tab;script&colon;alert(1)">x</a>',
    '<a href="java\nscript:alert(1)">x</a>',
    '<a href=" JavaScript:alert(1)">x</a>',
    '<a href="&#106;avascript:alert(1)">x</a>',
    '<a href="&#x6A;&#x61;vascript:alert(1)">x</a>',
    '<a href="vbscript:msgbox(1)">x</a>',
    '<a href="data:text/html;base64,PHNjcmlwdD4=">x</a>',
    '<a href="\u0001javascript:alert(1)">x</a>',
  ];
  for (const c of cases) assert.equal(sanitizeHtml(c), '<a>x</a>', c);
});

test('entity decoder', () => {
  assert.equal(decodeEntities('&#58;&#x3a;&colon;&amp;'), ':::&');
  assert.equal(decodeEntities('a&#0;b'), 'a' + String.fromCodePoint(0xfffd) + 'b');
});

test('<svg/onload>, <script/src> in a div block, iframe, style, form are escaped', () => {
  for (const src of [
    '<div>\n<svg/onload=alert(1)>\n</div>\n',
    '<div>\n<script/src=//x></script>\n</div>\n',
    '<div>\n<iframe src="https://x"></iframe>\n</div>\n',
    '<div>\n<style>a{}</style>\n<form action="x"><input></form>\n</div>\n',
    '<svg/onload=alert(1)>\n',
  ]) {
    const r = run(src);
    for (const bad of ['svg', 'script', 'iframe', 'style', 'form', 'input']) assert.ok(!hasLive(r.html, bad), `${bad} in ${JSON.stringify(src)}`);
    assert.ok(!attrNames(r.html).includes('onload'));
  }
});

test('style, srcdoc, formaction, on* and unknown attributes are removed, warnings have the unsafe-html category', () => {
  const r = run('<div style="x" onclick="a()" srcdoc="s" formaction="f" data-x="1" name="n">text</div>\n');
  assert.ok(r.html.includes('<div>text</div>'));
  assert.equal(r.warnings.filter((w) => w.category === 'unsafe-html').length, 6);
  assert.equal(r.warnings[0].line, 1);
});

test('data:image is allowed for img, svg+xml and data:text/html are forbidden', () => {
  assert.equal(sanitizeHtml('<img src="data:image/png;base64,AAAA">'), '<img src="data:image/png;base64,AAAA">');
  assert.equal(sanitizeHtml('<img src="data:image/svg+xml;base64,AAAA">'), '<img>');
  assert.equal(sanitizeHtml('<img src="data:text/html,x">'), '<img>');
  assert.equal(sanitizeHtml('<img src="javascript:alert(1)">'), '<img>');
});

test('safe img and a are kept; external links get rel', () => {
  assert.equal(sanitizeHtml('<img src=https://a.example/x.png alt=pic width=100>'), '<img src="https://a.example/x.png" alt="pic" width="100">');
  assert.equal(sanitizeHtml('<a href=https://a.example/p>x</a>'), '<a href="https://a.example/p" rel="noopener noreferrer">x</a>');
  assert.equal(sanitizeHtml('<a href="#sec" rel="opener">x</a>'), '<a href="#sec">x</a>');
  assert.equal(sanitizeHtml('<a href="mailto:a@b.c">x</a>'), '<a href="mailto:a@b.c">x</a>');
  assert.equal(sanitizeHtml('<a href="/rel/path?a=1&amp;b=2">x</a>'), '<a href="/rel/path?a=1&amp;b=2">x</a>');
  assert.equal(sanitizeHtml('<td colspan=2 align=center>x</td>'), '<td colspan="2" align="center">x</td>');
  assert.equal(sanitizeHtml('<details open><summary>s</summary>t</details>'), '<details open><summary>s</summary>t</details>');
  assert.equal(sanitizeHtml('<ol start="3"><li>x</li></ol>'), '<ol start="3"><li>x</li></ol>');
});

test('class is limited to [\\w -]', () => {
  assert.equal(sanitizeHtml('<div class="a b-c_d">x</div>'), '<div class="a b-c_d">x</div>');
  assert.equal(sanitizeHtml('<div class="a&quot; onclick=&quot;x">x</div>'), '<div>x</div>');
});

test('HTML comments are removed entirely, including unclosed ones', () => {
  assert.equal(sanitizeHtml('a<!-- <img src=x onerror=1> -->b'), 'ab');
  assert.equal(sanitizeHtml('a<!-- не закрыт <b>'), 'a');
  const r = run('текст <!-- секрет --> дальше\n\n<div>\n<!-- c -->\nx\n</div>\n');
  assert.ok(!r.html.includes('секрет') && !r.html.includes('&lt;!--') && !r.html.includes('<!--'));
});

test('DOM clobbering: reserved template ids and the bw- prefix are dropped', () => {
  for (const id of ['search', 'sidebar', 'theme-toggle', 'menu-toggle', 'SEARCH', 'bw-ai-panel', 'SpeechRecognition']) {
    assert.equal(sanitizeHtml(`<div id="${id}">x</div>`), '<div>x</div>', id);
  }
  assert.equal(sanitizeHtml('<div id="my-anchor">x</div>'), '<div id="my-anchor">x</div>');
  assert.ok(RESERVED_IDS.has('search') && RESERVED_IDS.has('sidebar'));
  assert.equal(sanitizeHtml('<form name="x"></form>'), '&lt;form name=&quot;x&quot;&gt;&lt;/form&gt;');
  assert.equal(sanitizeHtml('<img name="x" id="y">'), '<img id="y">');
});

test('regression: generator attributes are preserved', () => {
  const r = run('# Заголовок\n\n```java\nint x = 1;\n```\n\n| a |\n|---|\n| 1 |\n');
  assert.ok(r.html.includes('data-pagefind-ignore="all"'));
  assert.ok(r.html.includes('aria-hidden="true"'));
  assert.ok(r.html.includes('hljs-'));
  assert.ok(r.html.includes('class="table-wrap"'));
  assert.ok(r.html.includes('class="header-anchor"'));
});

test('markdown links with javascript: are rejected by markdown-it itself', () => {
  const r = run('[x](javascript:alert(1)) ![y](javascript:alert(2))');
  assert.ok(!/href="javascript/i.test(r.html));
  assert.ok(!/src="javascript/i.test(r.html));
});

test('inline html: attributes are cleaned, an unknown tag is shown as text', () => {
  const r = run('x <b onclick="a()">жирный</b> и <img src=x onerror=alert(1)> и <Custom>\n');
  assert.ok(r.html.includes('<b>жирный</b>'));
  assert.ok(!attrNames(r.html).includes('onerror'));
  assert.ok(r.html.includes('&lt;Custom&gt;'));
});

test('CSP: meta and header builders', () => {
  const header = buildCsp();
  assert.ok(header.includes("script-src 'self' 'wasm-unsafe-eval'"));
  assert.ok(header.includes("style-src 'self'"));
  assert.ok(!/unsafe-inline|unsafe-eval'/.test(header.replace('wasm-unsafe-eval', '')));
  assert.ok(header.includes("frame-ancestors 'none'"));
  assert.ok(!buildCsp({ meta: true }).includes('frame-ancestors'));
  assert.ok(header.includes("connect-src 'self';"));
  assert.ok(!/connect-src[^;]*https:/.test(header));
});

test('build: meta CSP, theme-init.js instead of inline scripts, no style=/on*=', async () => {
  const { read } = await buildFixture();
  const html = await read('java-core/index.html');
  assert.ok(html.includes('<meta http-equiv="Content-Security-Policy"'));
  assert.ok(!html.includes('frame-ancestors'));
  assert.ok(!html.includes('connect-src \'self\' https:'));
  assert.ok(/<script src="\/backend-wiki\/assets\/theme-init\.js"><\/script>/.test(html));
  assert.ok(!/<script(?![^>]*\ssrc=)/.test(html));
  assert.ok(!/<[a-z][^>]*\sstyle=/.test(html));
  assert.ok(!/<[a-z][^>]*\son[a-z]+=/.test(html));
  assert.ok(html.indexOf('theme-init.js') < html.indexOf('style.css'), 'theme-init before CSS');
  assert.ok(html.includes("connect-src 'self';"));
});
