import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = '.github/workflows/build-dist-zip.yml';
const text = await fs.readFile(path.join(ROOT, FILE), 'utf8');
const lines = text.split('\n');
// Lines without comment lines (`#`).
const code = lines.filter((l) => !/^\s*#/.test(l));
const codeText = code.join('\n');

test('workflow: no tabs, root keys', () => {
  assert.ok(!text.includes('\t'));
  for (const k of ['on:', 'permissions:', 'concurrency:']) {
    assert.ok(lines.some((l) => l === k || l.startsWith(k)), `missing ${k}`);
  }
});

test('workflow: triggers', () => {
  assert.match(text, /^ {2}gollum:\s*$/m);
  assert.match(text, /^ {2}push:\s*\n\s+branches: \[main\]/m);
  assert.match(text, /^ {2}workflow_dispatch:/m);
  assert.doesNotMatch(codeText, /pull_request_target/);
  assert.doesNotMatch(codeText, /pull_request:/);
});

test('workflow: permissions are exactly contents: read', () => {
  const i = lines.findIndex((l) => l === 'permissions:');
  assert.ok(i >= 0);
  const body = [];
  for (let j = i + 1; j < lines.length && (lines[j] === '' || /^\s/.test(lines[j])); j++) {
    if (lines[j].trim()) body.push(lines[j].trim());
  }
  assert.deepEqual(body, ['contents: read']);
});

test('workflow: no signs of deployment or secrets', () => {
  assert.doesNotMatch(codeText, /secrets\./);
  assert.doesNotMatch(codeText, /wrangler/i);
  assert.doesNotMatch(codeText, /uses:\s*cloudflare\//);
  assert.doesNotMatch(codeText, /CLOUDFLARE_API_TOKEN/);
  assert.doesNotMatch(codeText, /CLOUDFLARE_ACCOUNT_ID/);
});

test('workflow: the single source of the retention period', () => {
  assert.match(codeText, /^\s+RETENTION_DAYS: \d+\s*$/m);
  assert.match(codeText, /retention-days: \$\{\{ env\.RETENTION_DAYS \}\}/);
  assert.doesNotMatch(codeText, /retention-days:\s*\d/);
});

test('workflow: all uses are pinned by SHA', () => {
  const uses = code.filter((l) => /^\s*(-\s+)?uses:/.test(l));
  assert.ok(uses.length >= 4);
  for (const l of uses) assert.match(l, /@[0-9a-f]{40}(\s|$)/, l);
});

test('workflow: no ${{ in run blocks', () => {
  let runs = 0;
  for (let i = 0; i < code.length; i++) {
    const m = code[i].match(/^(\s*)(?:-\s+)?run:(.*)$/);
    if (!m) continue;
    runs++;
    const indent = code[i].match(/^\s*/)[0].length + (/^\s*-\s+run:/.test(code[i]) ? 2 : 0);
    const body = [m[2]];
    for (let j = i + 1; j < code.length; j++) {
      const l = code[j];
      if (l.trim() === '') { body.push(l); continue; }
      if (l.match(/^\s*/)[0].length <= indent) break;
      body.push(l);
    }
    assert.ok(!body.join('\n').includes('${{'), `run #${runs} contains \${{`);
  }
  assert.ok(runs >= 4);
});

test('workflow: required elements', () => {
  for (const s of ['archive: false', 'path: app/dist.zip', 'npm ci', 'npm test', 'npm run pack',
    'BASE_PATH: /', 'persist-credentials: false', 'timeout-minutes:']) {
    assert.ok(codeText.includes(s), `missing "${s}"`);
  }
});

test('workflow: the build report does not enter the artifact', () => {
  const paths = code.filter((l) => /^\s*path:/.test(l));
  assert.ok(paths.length > 0);
  for (const l of paths) assert.doesNotMatch(l, /build-report/);
});

test('workflow: Pack step passes EXCLUDE/OWN_WIKIS/SITE_TITLE from repository variables', () => {
  assert.match(codeText, /^\s+EXCLUDE: \$\{\{ vars\.EXCLUDE \}\}\s*$/m);
  assert.match(codeText, /^\s+OWN_WIKIS: \$\{\{ vars\.OWN_WIKIS \|\| github\.repository \}\}\s*$/m);
  assert.match(codeText, /^\s+SITE_TITLE: \$\{\{ vars\.SITE_TITLE \}\}\s*$/m);
});

test('workflow: Summary prints only the number of excluded pages, taken from build-report.json', () => {
  assert.match(codeText, /echo "Excluded pages: \$excluded"/);
  assert.match(codeText, /excludedCount[^\n]*build-report\.json/);
  assert.ok(!/echo[^\n]*\$\{?EXCLUDE\b/.test(codeText), 'the EXCLUDE value is never printed');
});

test('workflow: pack warnings are collected with the [pack] WARNING marker, no byte-spelled printf', () => {
  assert.ok(codeText.includes("grep -F '[pack] WARNING'"));
  assert.ok(!/printf\s+'\\x/.test(codeText));
});
