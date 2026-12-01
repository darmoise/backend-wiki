import test from 'node:test';
import assert from 'node:assert/strict';
import { isSafeHref, parseInline, parseMarkdown, renderBlocks } from '../site/assets/ai/safe-markdown.js';

// Mini DOM: enough to check what the renderer builds (serialization escapes text).
class Node_ {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.className = ''; this._text = null; }
  append(...c) { this.children.push(...c); }
  setAttribute(k, v) { this.attrs[k] = v; }
  set textContent(v) { this._text = String(v); }
  get textContent() { return this._text; }
}
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const doc = {
  createElement: (t) => new Node_(t),
  createTextNode: (t) => ({ text: t }),
  createDocumentFragment: () => new Node_('#frag'),
};
function ser(n) {
  if ('text' in n && !('tag' in n)) return esc(n.text);
  const attrs = Object.entries(n.attrs).map(([k, v]) => ` ${k}="${esc(v)}"`).join('');
  const inner = n._text !== null ? esc(n._text) : n.children.map(ser).join('');
  return n.tag === '#frag' ? inner : `<${n.tag}${attrs}>${inner}</${n.tag}>`;
}
const render = (src, sources = [], base = '/') => ser(renderBlocks(doc, parseMarkdown(src, sources.length), sources, base));
const SRC = [{ url: '/pg/#mvcc', title: 'MVCC' }, { url: '/kafka/', title: 'Kafka' }];

test('basic markup: paragraphs, breaks, bold, italic, code, lists, headings', () => {
  assert.equal(render('Привет **мир** и *курсив* и `код`'), '<p>Привет <strong>мир</strong> и <em>курсив</em> и <code>код</code></p>');
  assert.equal(render('а\nб\n\nв'), '<p>а<br></br>б</p><p>в</p>'.replace('<br></br>', '<br></br>'));
  assert.equal(render('- один\n- два'), '<ul><li>один</li><li>два</li></ul>');
  assert.equal(render('1. a\n2) b'), '<ol><li>a</li><li>b</li></ol>');
  assert.equal(render('## Заголовок'), '<p><strong>Заголовок</strong></p>');
  assert.equal(render('```js\nlet a = 1 < 2;\n```'), '<pre><code>let a = 1 &lt; 2;</code></pre>');
});

test('[n] links only point at provided sources; href comes from the array, not from the text', () => {
  assert.equal(render('см. [1] и [2]', SRC), '<p>см. <a href="/pg/#mvcc" title="MVCC">[1]</a> и <a href="/kafka/" title="Kafka">[2]</a></p>');
  assert.equal(render('[99] нет', SRC), '<p>[99] нет</p>');
  assert.equal(render('[0] и [1]', []), '<p>[0] и [1]</p>');
  assert.equal(render('[1](javascript:alert(1))', SRC), '<p>[1](javascript:alert(1))</p>');
  assert.ok(!render('[x](javascript:alert(1))', SRC).includes('<a'));
});

test('HTML, <script>, <img onerror>, markdown images and links are shown as text', () => {
  for (const evil of ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '[x](javascript:alert(1))', '![](http://evil.example/p.png)', '[a](https://evil.example)']) {
    const out = render(evil, SRC);
    assert.ok(!/<(script|img|a)\b/.test(out), `${evil} -> ${out}`);
  }
  assert.equal(render('<img src=x onerror=alert(1)>'), '<p>&lt;img src=x onerror=alert(1)&gt;</p>');
  assert.equal(render('![](http://x.example/a.png)'), '<p>![](http://x.example/a.png)</p>');
});

test('nested markers, unclosed markers and an unclosed ```', () => {
  assert.equal(render('**жирный *курсив* внутри**'), '<p><strong>жирный <em>курсив</em> внутри</strong></p>');
  assert.equal(render('**незакрыто и *тоже'), '<p>**незакрыто и *тоже</p>');
  assert.equal(render('`незакрыто'), '<p>`незакрыто</p>');
  assert.equal(render('```\nкод без конца\n<b>x</b>'), '<pre><code>код без конца\n&lt;b&gt;x&lt;/b&gt;</code></pre>');
  assert.equal(render('****'), '<p>****</p>');
  const deep = '**' + '*a'.repeat(50) + '**';
  assert.doesNotThrow(() => parseInline(deep, 0));
});

test('code does not process markup and links inside', () => {
  assert.equal(render('`**не жирный** [1]`', SRC), '<p><code>**не жирный** [1]</code></p>');
});

test('isSafeHref: only site paths', () => {
  assert.equal(isSafeHref('/pg/#a', '/'), true);
  assert.equal(isSafeHref('/wiki/pg/', '/wiki/'), true);
  assert.equal(isSafeHref('/other/', '/wiki/'), false);
  for (const bad of ['//evil.example/', 'javascript:alert(1)', 'https://evil.example/', '/ x', null, undefined]) assert.equal(isSafeHref(bad, '/'), false, String(bad));
});

test('a source with an unsafe href is shown as text', () => {
  assert.equal(render('[1]', [{ url: 'javascript:alert(1)' }]), '<p>[1]</p>');
  assert.equal(render('[1]', [{ url: '//evil.example' }]), '<p>[1]</p>');
});
