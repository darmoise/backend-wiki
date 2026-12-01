import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { buildVocab, loadSynonyms, validateSynonyms, VOCAB_MAX_BYTES } from '../build/vocab.mjs';
import { buildFixture, tmpDir } from './helpers.mjs';

test('vocabulary: frequency >= 2, headings and inline code weigh more, URLs are excluded', () => {
  const v = buildVocab([
    { source: 'Kafka kafka consumer\n\nsingleton https://example.com/hiddenword/path `Mockito` text', title: 'Kafka', headings: [{ title: 'Mockito intro' }] },
    { source: 'consumer producer producer', headings: [] },
  ]);
  assert.ok(v.includes('kafka') && v.includes('consumer') && v.includes('producer') && v.includes('mockito'));
  assert.ok(!v.includes('singleton') && !v.includes('hiddenword'));
  assert.ok(v.indexOf('kafka') < v.indexOf('producer'));
});

test('vocabulary: size limit', () => {
  const words = Array.from({ length: 20000 }, (_, i) => `term${i}abc`).join(' ');
  const v = buildVocab([{ source: words + ' ' + words }]);
  assert.ok(JSON.stringify({ v: 1, terms: v }).length <= VOCAB_MAX_BYTES);
  assert.ok(v.length > 1000);
});

test('build: vocab.json has no terms of excluded pages', async () => {
  const { read, report } = await buildFixture({
    env: { EXCLUDE: 'Secret-*.md' },
    prepare: async (dir) => {
      await fs.writeFile(path.join(dir, 'Pub.md'), '# Pub\n\nUniquepublishedterm Uniquepublishedterm\n');
      await fs.writeFile(path.join(dir, 'Secret-Notes.md'), '# S\n\nSecretexcludedterm Secretexcludedterm Secretexcludedterm\n');
    },
  });
  const vocab = JSON.parse(await read('assets/vocab.json'));
  assert.ok(vocab.terms.includes('uniquepublishedterm'));
  assert.ok(!vocab.terms.includes('secretexcludedterm'));
  assert.ok(report.vocabTerms > 0);
  assert.ok(!(await read('assets/vocab.json')).includes('Secretexcluded'));
  assert.ok(JSON.parse(await read('assets/synonyms.json')).postgres.includes('постгрес'));
});

test('synonyms.json validation: clear errors', async () => {
  assert.throws(() => validateSynonyms([]), /the root must be an object/);
  assert.throws(() => validateSynonyms({ a: 'x' }), /array of strings/);
  assert.throws(() => validateSynonyms({ a: [''] }), /empty or non-string/);
  assert.throws(() => validateSynonyms({ a: [1] }), /empty or non-string/);
  assert.deepEqual(validateSynonyms({ a: ['b'] }), { a: ['b'] });
  const dir = await tmpDir();
  await fs.writeFile(path.join(dir, 'bad.json'), '{oops');
  await assert.rejects(loadSynonyms(path.join(dir, 'bad.json')), /invalid JSON/);
  await assert.rejects(loadSynonyms(path.join(dir, 'none.json')), /could not read/);
});
