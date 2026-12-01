import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ASSETS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'site', 'assets');

async function jsFiles(dir) {
  const out = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await jsFiles(p)));
    else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

test('search/ and ai/ modules import in Node (no window/document access at top level)', async () => {
  for (const f of (await jsFiles(path.join(ASSETS, 'search'))).concat(await jsFiles(path.join(ASSETS, 'ai')))) {
    await import(pathToFileURL(f).href);
  }
});

test('site JS has no innerHTML/outerHTML/insertAdjacentHTML/document.write/eval or setAttribute("style")', async () => {
  for (const f of await jsFiles(ASSETS)) {
    const src = await fs.readFile(f, 'utf8');
    const code = src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const bad of [/\.innerHTML\b/, /\.outerHTML\b/, /insertAdjacentHTML/, /document\.write/, /\beval\s*\(/, /new Function\s*\(/, /setAttribute\(\s*['"]style['"]/, /\.style\.cssText/]) {
      assert.ok(!bad.test(code), `${path.relative(ASSETS, f)}: ${bad}`);
    }
  }
});

test('the template and JS have no style="" and no third-party domains', async () => {
  const tpl = await fs.readFile(path.join(ASSETS, '..', 'template.mjs'), 'utf8');
  assert.ok(!/style=/.test(tpl));
  for (const f of await jsFiles(ASSETS)) {
    const src = await fs.readFile(f, 'utf8');
    const urls = [...src.matchAll(/https?:\/\/[A-Za-z0-9][^\s'"`)]*/g)].map((m) => m[0]);
    assert.deepEqual(urls.filter((u) => !/localhost|w3\.org/.test(u)), [], path.relative(ASSETS, f));
  }
});

test('the AI is called only on an explicit action: search, voice and page load do not import the API client', async () => {
  for (const f of ['search/search-ui.js', 'search/search-core.js', 'search/voice.js', 'search/query-expand.js']) {
    const src = await fs.readFile(path.join(ASSETS, f), 'utf8');
    assert.ok(!/llm-client|assistant-ui/.test(src), f);
  }
  const ui = await fs.readFile(path.join(ASSETS, 'ai', 'assistant-ui.js'), 'utf8');
  // ask()/rephrase() calls come only from click handlers
  assert.ok(/addEventListener\('click', rephrase\)/.test(ui) && /addEventListener\('click', ask\)/.test(ui));
  assert.equal((ui.match(/(?<!function )\brephrase\(\)/g) ?? []).length, 0);
  assert.equal((ui.match(/(?<!function )(?<![.\w])ask\(\)/g) ?? []).length, 0);
  const app = await fs.readFile(path.join(ASSETS, 'app.js'), 'utf8');
  assert.ok(!/\bchat\(|rephrase\(|testConnection\([^)]*\)\s*;/.test(app.replace(/llm: \{[^}]*\}/, '')), 'app.js does not call the AI by itself');
});
