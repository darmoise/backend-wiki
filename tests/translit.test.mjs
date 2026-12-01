import test from 'node:test';
import assert from 'node:assert/strict';
import { fixLayout, latToRu, ruToLat, ruToLatVariants } from '../site/assets/search/translit.js';

test('Russian -> Latin: colloquial variants', () => {
  assert.equal(ruToLat('постгрес'), 'postgres');
  assert.ok(ruToLatVariants('постгресс').includes('postgres'));
  assert.ok(ruToLatVariants('постгресс').includes('postgress'));
  assert.equal(ruToLat('джава'), 'java');
  assert.equal(ruToLat('кафка'), 'kafka');
  assert.equal(ruToLat('редис'), 'redis');
  assert.equal(ruToLat('Ёлка'), 'elka');
});

test('GOST 7.79-B is among the variants', () => {
  assert.ok(ruToLatVariants('щука').includes('shhuka'));
  assert.ok(ruToLatVariants('юла').includes('jula'));
});

test('variants are unique and deterministic; non-Cyrillic gives []', () => {
  const a = ruToLatVariants('транзакция');
  assert.deepEqual(a, ruToLatVariants('транзакция'));
  assert.equal(new Set(a).size, a.length);
  assert.deepEqual(ruToLatVariants('kafka'), []);
});

test('Latin -> Russian', () => {
  assert.equal(latToRu('kafka'), 'кафка');
  assert.equal(latToRu('postgres'), 'постгрес');
  assert.equal(latToRu('redis'), 'редис');
  assert.equal(latToRu('java'), 'джава');
  assert.equal(latToRu('привет'), '');
});

test('keyboard layout JCUKEN <-> QWERTY', () => {
  assert.equal(fixLayout('зщыепкуы'), 'postgres');
  assert.equal(fixLayout('gjcnuhtc'), 'постгрес');
  assert.equal(fixLayout('abc123'), '');
  assert.equal(fixLayout('смесьmix'), '');
});
