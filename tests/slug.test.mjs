import test from 'node:test';
import assert from 'node:assert/strict';
import { assignSlugs, githubSlug, pageSlug, titleFromPath } from '../build/slug.mjs';

test('title is taken from the file name only', () => {
  assert.equal(titleFromPath('JVM-(Memory-Leak).md'), 'JVM (Memory Leak)');
  assert.equal(titleFromPath("Java-What's-New.md"), "Java What's New");
  assert.equal(titleFromPath('docs/__PostgreSQL.md'), 'PostgreSQL');
  assert.equal(titleFromPath('DevOps-и-Infra.md'), 'DevOps и Infra');
  assert.equal(titleFromPath('Authentication-&-Authorization.md'), 'Authentication & Authorization');
});

test('page slug: special characters, Cyrillic, nesting', () => {
  assert.equal(pageSlug('Authentication-&-Authorization.md'), 'authentication-authorization');
  assert.equal(pageSlug('JVM-(Memory-Leak).md'), 'jvm-memory-leak');
  assert.equal(pageSlug("Java-What's-New.md"), 'java-what-s-new');
  assert.equal(pageSlug('DevOps-и-Infra.md'), 'devops-и-infra');
  assert.equal(pageSlug('docs/__PostgreSQL.md'), 'docs/postgresql');
  assert.equal(pageSlug('!!!.md'), 'page');
});

test('slug collisions: suffixes -2, -3 and a notice', () => {
  const seen = [];
  const m = assignSlugs(['A-B.md', 'A_B.md', 'a b.md'], [], (rel, base, slug) => seen.push([rel, slug]));
  assert.deepEqual([...m.values()], ['a-b', 'a-b-2', 'a-b-3']);
  assert.equal(seen.length, 2);
});

test('reserved slugs (toc, assets, pagefind) are not taken by pages', () => {
  const m = assignSlugs(['Toc.md', 'Assets.md'], ['toc', 'assets']);
  assert.deepEqual([...m.values()], ['toc-2', 'assets-2']);
});

test('githubSlug: case, punctuation, Cyrillic', () => {
  assert.equal(githubSlug('Методы:'), 'методы');
  assert.equal(githubSlug('Auth & Authz: (v2)!'), 'auth--authz-v2');
  assert.equal(githubSlug('Snake_case и kebab-case'), 'snake_case-и-kebab-case');
  assert.equal(githubSlug('Переполнение'), 'переполнение');
});

test('the first slug segment does not match a service directory', () => {
  const seen = [];
  const m = assignSlugs(['assets/Logo.md', 'Pagefind/x.md', 'ok/assets.md'], ['assets', 'pagefind', 'toc'], (rel, b, slug) => seen.push(slug));
  assert.deepEqual([...m.values()], ['assets-2/logo', 'pagefind-2/x', 'ok/assets']);
  assert.equal(seen.length, 2);
});
