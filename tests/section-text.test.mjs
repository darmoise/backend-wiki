import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSections, loadSectionText, MAX_SECTION_CHARS, selectSections, sliceByLocations, sliceSection, truncateText } from '../site/assets/ai/section-text.js';

const h = (level, id, text) => ({ level, id, text });
const p = (text) => ({ tag: 'p', text });
const nodes = [
  h(1, 'a', 'A'), p('вступление'),
  h(2, 'b', 'B'), p('текст B'), h(3, 'b1', 'B1'), p('текст B1'),
  h(2, 'c', 'C'), p('текст C'),
  h(1, 'd', 'D'), p('текст D (последняя секция)'),
];

test('section boundaries by level: nested ones are included, an equal/higher level ends it', () => {
  assert.equal(sliceSection(nodes, 'b').text, 'текст B\n\nB1\n\nтекст B1'); // headings of nested sections are preserved
  assert.equal(sliceSection(nodes, 'b1').text, 'текст B1');
  assert.equal(sliceSection(nodes, 'c').text, 'текст C');
  assert.equal(sliceSection(nodes, 'a').text, 'вступление\n\nB\n\nтекст B\n\nB1\n\nтекст B1\n\nC\n\nтекст C');
});

test('the last section runs to the end of the document; no anchor -> null', () => {
  assert.equal(sliceSection(nodes, 'd').text, 'текст D (последняя секция)');
  assert.equal(sliceSection(nodes, 'нет'), null);
});

test('length limit: truncation at a paragraph boundary with an ellipsis', () => {
  const long = Array.from({ length: 10 }, (_, i) => `абзац ${i} ${'x'.repeat(100)}`).join('\n\n');
  const t = truncateText(long, 350);
  assert.ok(t.length <= 352);
  assert.ok(t.endsWith('…'));
  assert.ok(!t.includes('абзац 9'));
  assert.equal(truncateText('коротко', 100), 'коротко');
  assert.equal(MAX_SECTION_CHARS, 3000);
  const big = sliceSection([h(1, 'x', 'X'), p('y'.repeat(5000))], 'x', 3000);
  assert.ok(big.text.length <= 3002);
});

test('content slice by locations: up to the next heading of the same/higher level', () => {
  const content = 'a0 a1 b2 b3 b4 c5 c6 d7';
  const anchors = [{ element: 'h1', location: 0 }, { element: 'h2', location: 2 }, { element: 'h3', location: 3 }, { element: 'h2', location: 5 }];
  assert.equal(sliceByLocations(content, anchors[1], anchors), 'b2 b3 b4');
  assert.equal(sliceByLocations(content, anchors[3], anchors), 'c5 c6 d7');
  assert.equal(sliceByLocations('', anchors[1], anchors), null);
  assert.equal(sliceByLocations(content, {}, anchors), null);
});

const page = (title, subs, extra = {}) => ({ key: `/${title}/`, data: { url: `/${title}/`, meta: { title }, ...extra }, subResults: subs });
const sub = (url, title, extra = {}) => ({ url, title, anchor: { id: url.split('#')[1], element: 'h2', text: title, location: 2 }, ...extra });

test('selectSections: sub_results in order, a page without sections taken whole, limit N', () => {
  const pages = [page('pg', [sub('/pg/#m', 'MVCC'), sub('/pg/#v', 'Vacuum')]), page('redis', []), page('kafka', [sub('/kafka/#t', 'Topics')])];
  const d = selectSections(pages, 3);
  assert.deepEqual(d.map((x) => [x.pageTitle, x.sectionTitle, x.anchorId]), [['pg', 'MVCC', 'm'], ['pg', 'Vacuum', 'v'], ['redis', '', null]]);
  assert.equal(selectSections(pages, 1).length, 1);
});

test('loadSectionText: DOM path, with query/hash dropped for fetch', async () => {
  const calls = [];
  const fetchImpl = async (url) => { calls.push(url); return { ok: true, text: async () => '<html/>' }; };
  const d = selectSections([page('pg', [sub('/pg/?highlight=a#b', 'B')])], 1)[0];
  const r = await loadSectionText(d, { fetchImpl, parseHtml: () => nodes });
  assert.deepEqual(calls, ['/pg/']);
  assert.equal(r.source, 'dom');
  assert.equal(r.text, 'текст B\n\nB1\n\nтекст B1');
});

test('fallback: no anchor in the DOM -> content slice -> plain_excerpt -> excerpt; nothing -> null', async () => {
  const failingFetch = async () => ({ ok: false, text: async () => '' });
  const anchors = [{ element: 'h2', location: 2 }, { element: 'h2', location: 5 }];
  const withContent = page('pg', [sub('/pg/#x', 'X')], { content: 'a0 a1 b2 b3 b4 c5', anchors });
  let r = await loadSectionText(selectSections([withContent], 1)[0], { fetchImpl: failingFetch, parseHtml: () => nodes });
  assert.deepEqual(r, { text: 'b2 b3 b4', source: 'content-slice' });

  const plain = page('pg', [sub('/pg/#x', 'X', { plain_excerpt: 'простой &lt;текст&gt;' })]);
  plain.subResults[0].anchor = undefined;
  r = await loadSectionText(selectSections([plain], 1)[0], { fetchImpl: failingFetch, parseHtml: () => nodes });
  assert.equal(r.source, 'plain_excerpt');

  const exOnly = page('pg', [], { excerpt: 'до <mark>слово</mark> <script>x</script> после' });
  r = await loadSectionText(selectSections([exOnly], 1)[0], {});
  assert.equal(r.source, 'excerpt');
  assert.equal(r.text, 'до слово x после'); // tags are dropped, only text remains

  const none = page('pg', []);
  assert.equal(await loadSectionText(selectSections([none], 1)[0], {}), null);
});

test('a page without sections: the whole content (with a limit)', async () => {
  const r = await loadSectionText(selectSections([page('p', [], { content: 'слово '.repeat(2000) })], 1)[0], {});
  assert.equal(r.source, 'content');
  assert.ok(r.text.length <= 3002);
});

test('loadSections skips sections without text and does not fail on fetch errors', async () => {
  const d = selectSections([page('a', [sub('/a/#x', 'X')], { content: 'w0 w1 w2' }), page('none', [])], 5);
  const out = await loadSections(d, { fetchImpl: async () => { throw new Error('net'); }, parseHtml: () => nodes });
  assert.equal(out.length, 1);
  assert.equal(out[0].pageTitle, 'a');
});
