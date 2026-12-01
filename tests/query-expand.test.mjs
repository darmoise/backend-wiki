import test from 'node:test';
import assert from 'node:assert/strict';
import { expandQuery, expandQueryDetailed, levenshtein, MAX_VARIANTS, nearestTerms, normalizeQuery } from '../site/assets/search/query-expand.js';
import { readFileSync } from 'node:fs';

const synonyms = JSON.parse(readFileSync(new URL('../config/synonyms.json', import.meta.url), 'utf8'));
const vocab = ['postgres', 'postgresql', 'kafka', 'redis', 'mockito', 'concurrenthashmap', 'transaction', 'java', 'spring'];

test('normalization: case, yo, whitespace', () => {
  assert.equal(normalizeQuery('  ЁЛКА   Тест \n'), 'елка тест');
  assert.equal(normalizeQuery(null), '');
});

test('Cyrillic postgres -> postgres (synonyms and dictionary)', () => {
  const v = expandQuery('постгрес', { vocab, synonyms });
  assert.equal(v[0], 'постгрес');
  assert.ok(v.includes('postgres'));
  assert.ok(expandQuery('постгрес', { vocab }).includes('postgres'), 'dictionary only, no synonyms');
  assert.ok(expandQuery('постгрес', {}).includes('postgres'), 'no dictionary and no synonyms: the main transliteration');
});

test('keyboard layout: a Cyrillic string typed on Latin keys -> postgres', () => {
  assert.ok(expandQuery('зщыепкуы', { vocab, synonyms }).includes('postgres'));
  assert.ok(expandQuery('gjcnuhtc', { vocab, synonyms }).includes('postgres'));
});

test('Cyrillic kafka -> kafka, java -> java, redis -> redis', () => {
  assert.ok(expandQuery('кафка', { vocab, synonyms }).includes('kafka'));
  assert.ok(expandQuery('джава', { vocab, synonyms: {} }).includes('java'));
  assert.ok(expandQuery('редис', { vocab, synonyms: {} }).includes('redis'));
});

test('nearest dictionary terms (typos)', () => {
  assert.deepEqual(nearestTerms('mokito', ['mockito', 'kafka']), ['mockito']);
  assert.ok(expandQuery('мокито', { vocab }).includes('mockito'));
  assert.ok(expandQuery('postgre', { vocab }).includes('postgres'));
  assert.ok(expandQuery('kafkaa', { vocab }).includes('kafka'));
  assert.deepEqual(nearestTerms('kafk', ['kafka']), [], 'words shorter than 5 characters are not corrected');
  assert.equal(levenshtein('kitten', 'sitting', 5), 3);
  assert.equal(levenshtein('abcdef', 'uvwxyz', 2), 3);
});

test('limit of 6 variants, deduplication, determinism', () => {
  const opts = { vocab, synonyms, extra: ['постгрес', 'постгресс', 'postgres', 'пг'] };
  const a = expandQuery('postgres', opts);
  assert.ok(a.length <= MAX_VARIANTS);
  assert.equal(new Set(a).size, a.length);
  assert.deepEqual(a, expandQuery('postgres', opts));
  assert.equal(a[0], 'postgres');
  assert.ok(expandQuery('kafka', { vocab, synonyms, limit: 2 }).length <= 2);
});

test('voice hypotheses end up in the variants', () => {
  const v = expandQuery('постгрес', { vocab, synonyms, extra: ['пост грес', 'постгре'] });
  assert.ok(v.includes('пост грес'));
});

test('multi-word query: words are replaced in place', () => {
  const v = expandQuery('постгрес индексы', { vocab, synonyms });
  assert.ok(v.some((x) => x.startsWith('postgres ')));
});

test('empty and whitespace-only queries', () => {
  assert.deepEqual(expandQuery('', {}), []);
  assert.deepEqual(expandQuery('   ', {}), []);
});

test('unknown word without alternatives: only the original', () => {
  assert.deepEqual(expandQuery('qwertyzzz', { vocab: [], synonyms: {} }).filter((x) => x === 'qwertyzzz').length, 1);
});

test('a multi-word synonym works as a phrase, without noise from nearest terms', () => {
  const v = expandQuery('спринг бут', { vocab: [...vocab, 'string', 'but'], synonyms });
  assert.equal(v[0], 'спринг бут', 'the original stays first');
  assert.ok(v.includes('spring boot'));
  assert.ok(!v.some((x) => /string|but/.test(x)), v.join(' | '));
  const w = expandQuery('спринг бут тест', { vocab, synonyms });
  assert.ok(w.some((x) => x.startsWith('spring boot')), w.join(' | '));
});

test('spring boot does not produce a doubled Cyrillic boot', () => {
  const v = expandQuery('spring boot', { vocab, synonyms });
  assert.equal(v[0], 'spring boot');
  assert.ok(v.every((x) => !/бут бут/.test(x)), v.join(' | '));
  assert.ok(v.includes('спринг бут'));
});

test('exact synonyms/transliterations are marked exact (weight 1.0), fuzzy ones and the original are not', () => {
  const d = expandQueryDetailed('докер', { vocab: [...vocab, 'docker'], synonyms });
  assert.deepEqual(d[0], { q: 'докер', exact: false });
  assert.deepEqual(d.find((x) => x.q === 'docker'), { q: 'docker', exact: true });
  const f = expandQueryDetailed('мокито', { vocab, synonyms: {} });
  assert.equal(f.find((x) => x.q === 'mockito').exact, false, 'a typo fix is not an exact match');
});

test('a nearest term is not added if there is an exact synonym/transliteration', () => {
  const v = expandQuery('спринг', { vocab: [...vocab, 'string'], synonyms });
  assert.ok(v.includes('spring') && !v.includes('string'));
  const u = expandQuery('мокито', { vocab, synonyms: {} });
  assert.ok(u.includes('mockito'), 'without an exact match typos are still corrected');
});
