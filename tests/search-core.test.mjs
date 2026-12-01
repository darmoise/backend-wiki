import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLink, excerptToSegments, fetchUrl, highlightTerms, MAX_SEARCH_CALLS, pageKey, pickSections, rrfMerge, runSearch,
} from '../site/assets/search/search-core.js';

const item = (key, extra = {}) => ({ key, data: { url: key, ...extra } });

test('pageKey: no query and hash, Cyrillic is decoded', () => {
  assert.equal(pageKey('/kafka/?highlight=a#sec'), '/kafka/');
  assert.equal(pageKey('/%D0%BA%D0%B0%D1%84%D0%BA%D0%B0/#x'), '/кафка/');
  assert.equal(pageKey('/bad%/'), '/bad%/');
});

test('RRF: order, deduplication, weights', () => {
  const merged = rrfMerge([
    { weight: 1, items: [item('/a/'), item('/b/'), item('/c/')] },
    { weight: 0.7, items: [item('/b/'), item('/d/')] },
  ]);
  assert.deepEqual(merged.map((m) => m.key), ['/b/', '/a/', '/c/', '/d/']);
  assert.ok(Math.abs(merged[0].score - (1 / 62 + 0.7 / 61)) < 1e-12);
  assert.deepEqual(merged[0].matched, [0, 1]);
  assert.equal(new Set(merged.map((m) => m.key)).size, merged.length);
});

test('RRF: the original weighs more at equal ranks', () => {
  const m = rrfMerge([{ weight: 1, items: [item('/o/')] }, { weight: 0.7, items: [item('/v/')] }]);
  assert.deepEqual(m.map((x) => x.key), ['/o/', '/v/']);
});

test('RRF: deterministic order on ties, null lists are skipped', () => {
  const a = rrfMerge([null, { weight: 1, items: [item('/x/')] }, { weight: 1, items: [item('/y/')] }]);
  assert.deepEqual(a.map((m) => m.key), ['/x/', '/y/']);
});

test('RRF: sub_results are merged without duplicates', () => {
  const s1 = { url: '/a/#1' };
  const s2 = { url: '/a/#2' };
  const m = rrfMerge([
    { weight: 1, items: [item('/a/', { sub_results: [s1] })] },
    { weight: 0.7, items: [item('/a/', { sub_results: [s1, s2] })] },
  ]);
  assert.deepEqual(m[0].subResults.map((s) => s.url), ['/a/#1', '/a/#2']);
});

function fakePagefind(table, { failOn = [] } = {}) {
  const calls = [];
  return {
    calls,
    async search(q) {
      calls.push(q);
      if (failOn.includes(q)) throw new Error('boom');
      return { results: (table[q] ?? []).map((url) => ({ id: url, data: async () => ({ url, meta: { title: url } }) })) };
    },
  };
}

test('runSearch: merging over variants, call limit, variant deduplication', async () => {
  const pf = fakePagefind({ постгрес: ['/x/'], postgres: ['/pg/', '/x/'] });
  const r = await runSearch(pf, ['постгрес', 'postgres', 'postgres', '', '  ']);
  assert.deepEqual(pf.calls, ['постгрес', 'postgres']);
  assert.deepEqual(r.pages.map((p) => p.key), ['/x/', '/pg/']);
  const many = Array.from({ length: 30 }, (_, i) => `v${i}`);
  const pf2 = fakePagefind({});
  await runSearch(pf2, many);
  assert.equal(pf2.calls.length, MAX_SEARCH_CALLS);
});

test('runSearch: a partial failure is tolerated, a full one is an error; top 10', async () => {
  const pf = fakePagefind({ a: ['/1/'] }, { failOn: ['b'] });
  assert.equal((await runSearch(pf, ['a', 'b'])).pages.length, 1);
  await assert.rejects(runSearch(fakePagefind({}, { failOn: ['a'] }), ['a']), /search-failed/);
  const urls = Array.from({ length: 25 }, (_, i) => `/p${i}/`);
  assert.equal((await runSearch(fakePagefind({ q: urls }), ['q'])).pages.length, 10);
});

test('excerpt: only text and mark, other tags are dropped, entities are decoded', () => {
  const segs = excerptToSegments('a &lt;b&gt; <mark>hit</mark> &amp; <script>alert(1)</script><img src=x onerror=alert(1)> tail');
  assert.deepEqual(segs.filter((s) => s.mark).map((s) => s.text), ['hit']);
  const text = segs.map((s) => s.text).join('');
  assert.ok(text.includes('a <b> hit & '));
  assert.ok(!text.includes('<script') && !text.includes('<img') && !text.includes('onerror'));
  assert.deepEqual(excerptToSegments(undefined), []);
  assert.deepEqual(excerptToSegments('<mark>x</mark>y'), [{ text: 'x', mark: true }, { text: 'y', mark: false }]);
});

test('sections, links and highlighting', () => {
  const subs = [{ url: '/a/#x' }, { url: '/a/' }, { url: '/a/#y?highlight=q' }, { url: '/a/#z' }, { url: '/a/#w' }];
  assert.equal(pickSections(subs, 3).length, 3);
  assert.equal(pickSections(null).length, 0);
  assert.deepEqual(highlightTerms(['пост грес', 'postgres', 'postgres']), ['пост', 'грес', 'postgres']);
  assert.equal(buildLink('/a/?highlight=old#sec', ['x y', 'z']), '/a/?highlight=x%20y&highlight=z#sec');
  assert.equal(buildLink('/a/', []), '/a/');
  assert.equal(fetchUrl('/a/?highlight=q#sec'), '/a/');
});

test('runSearch: an exact variant gets the original weight, a regular one 0.7; the original first', async () => {
  const pf = fakePagefind({ докер: ['/noise/'], docker: ['/docker/'], other: ['/o/'] });
  const r = await runSearch(pf, ['докер', { q: 'docker', exact: true }, { q: 'other', exact: false }]);
  assert.deepEqual(r.variants, ['докер', 'docker', 'other']);
  assert.deepEqual(r.pages.map((p) => p.key), ['/noise/', '/docker/', '/o/']);
  assert.ok(Math.abs(r.pages[1].score - 1 / 61) < 1e-12, 'weight 1.0');
  assert.ok(Math.abs(r.pages[2].score - 0.7 / 61) < 1e-12, 'weight 0.7');
});
