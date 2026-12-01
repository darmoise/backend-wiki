import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { tmpDir, buildFixture, FIXTURES } from './helpers.mjs';
import { pack } from '../scripts/pack.mjs';
import { collectFiles, writeZip, crc32, EXCLUDED_BASENAMES } from '../build/zip.mjs';

/** Independent zip parsing: EOCD -> central directory -> data. */
function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  assert.ok(eocd >= 0, 'EOCD not found');
  const total = buf.readUInt16LE(eocd + 10);
  assert.equal(buf.readUInt16LE(eocd + 8), total);
  let p = buf.readUInt32LE(eocd + 16);
  assert.equal(buf.readUInt32LE(eocd + 12) + p, eocd, 'central directory is adjacent to EOCD');
  const entries = new Map();
  for (let i = 0; i < total; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50);
    const e = {
      madeBy: buf.readUInt16LE(p + 4),
      flags: buf.readUInt16LE(p + 8),
      method: buf.readUInt16LE(p + 10),
      time: buf.readUInt16LE(p + 12),
      date: buf.readUInt16LE(p + 14),
      crc: buf.readUInt32LE(p + 16),
      csize: buf.readUInt32LE(p + 20),
      usize: buf.readUInt32LE(p + 24),
      extAttrs: buf.readUInt32LE(p + 38),
    };
    const nl = buf.readUInt16LE(p + 28);
    const off = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nl).toString('utf8');
    assert.equal(buf.readUInt32LE(off), 0x04034b50);
    assert.equal(buf.readUInt16LE(off + 6), e.flags);
    assert.equal(buf.readUInt32LE(off + 14), e.crc, 'crc in the local header');
    assert.equal(buf.readUInt32LE(off + 18), e.csize);
    assert.equal(buf.readUInt32LE(off + 22), e.usize);
    const start = off + 30 + buf.readUInt16LE(off + 26) + buf.readUInt16LE(off + 28);
    const raw = buf.subarray(start, start + e.csize);
    e.data = e.method === 8 ? zlib.inflateRawSync(raw) : raw;
    entries.set(name, e);
    p += 46 + nl;
  }
  return entries;
}

async function listFiles(dir, prefix = '') {
  const out = [];
  for (const e of await fs.readdir(path.join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await listFiles(dir, rel)));
    else out.push(rel);
  }
  return out;
}

const okSpawn = () => ({ status: 0, signal: null });
const recorder = (result = { status: 0, signal: null }) => {
  const calls = [];
  const fn = (step, args, opts) => {
    calls.push({ step, args, opts });
    return typeof result === 'function' ? result(step) : result;
  };
  fn.calls = calls;
  return fn;
};

/** Builds the fixture and prepares the env for pack; ZIP_FILE in a separate temporary directory. */
async function setup(extraEnv = {}) {
  const fx = await buildFixture({ env: { BASE_PATH: '/' } });
  const zipDir = await tmpDir();
  const env = {
    ...process.env,
    CONTENT_DIR: fx.contentDir,
    OUT_DIR: fx.config.outDir,
    REPORT_FILE: fx.config.reportFile,
    ZIP_FILE: path.join(zipDir, 'dist.zip'),
    BASE_PATH: '/',
    PAGEFIND: '0',
    EXCLUDE: 'Secret-*.md',
    OWN_WIKIS: 'example-owner/example-wiki,example-owner/other-wiki',
    ...extraEnv,
  };
  const logs = [];
  const run = (opts = {}) => pack({ env, cwd: fx.root, log: (m) => logs.push(m), spawn: recorder(), ...opts });
  return { fx, env, zipDir, zipFile: env.ZIP_FILE, logs, run, out: fx.config.outDir };
}

test('archive content matches dist', async () => {
  const s = await setup();
  const r = await s.run();
  assert.equal(r.code, 0, s.logs.join('\n'));
  assert.deepEqual(r.warnings.filter((w) => !w.startsWith('smoke skipped')), []);
  const zip = readZip(await fs.readFile(s.zipFile));
  const expected = (await listFiles(s.out)).filter((f) => !EXCLUDED_BASENAMES.includes(path.basename(f)) && !f.split('/').some((x) => x.startsWith('.')));
  assert.deepEqual([...zip.keys()].sort(), expected.sort());
  assert.equal(r.files, expected.length);
  for (const must of ['index.html', '404.html', 'assets/app.js', 'кириллица-тест/index.html']) assert.ok(zip.has(must), must);
  for (const name of zip.keys()) {
    assert.ok(!name.startsWith('dist/') && !name.startsWith('/') && !name.startsWith('./'), name);
    assert.ok(!name.includes('build-report.json') && !name.includes('.wiki-site-build'), name);
  }
  assert.ok(await fs.stat(path.join(s.out, '.wiki-site-build')), 'the marker is in dist but not in the archive');
  for (const [name, e] of zip) {
    const disk = await fs.readFile(path.join(s.out, ...name.split('/')));
    assert.ok(disk.equals(e.data), name);
    assert.equal(e.crc, crc32(disk), name);
    assert.equal(e.madeBy, 0x0314);
    assert.equal(e.flags & 0x0800, 0x0800);
    assert.equal(e.flags & 0x0008, 0);
    assert.equal(e.date, 0x0021);
    assert.equal(e.time, 0x0000);
    assert.equal(e.extAttrs, (0o100644 << 16) >>> 0);
    assert.ok([0, 8].includes(e.method));
  }
  assert.equal(zip.get('кириллица-тест/index.html').data.toString('utf8'), await fs.readFile(path.join(s.out, 'кириллица-тест', 'index.html'), 'utf8'));
  assert.ok(s.logs.some((l) => l.includes(s.zipFile)), 'the summary contains the archive path');
  assert.ok(s.logs.some((l) => l.includes('/llm/v1')));
  assert.ok(s.logs.some((l) => l.includes('frame-ancestors')));
});

test('unzip -t accepts the archive', async (t) => {
  if (spawnSync('unzip', ['-v']).error) return t.skip('unzip is not installed');
  const s = await setup();
  assert.equal((await s.run()).code, 0);
  const r = spawnSync('unzip', ['-t', s.zipFile], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /No errors/);
});

test('service files do not get into the archive and are counted', async () => {
  const s = await setup();
  const base = await collectFiles(s.out);
  const baseSkipped = base.skipped.length;
  await fs.writeFile(path.join(s.out, '.DS_Store'), 'x');
  await fs.writeFile(path.join(s.out, 'Thumbs.db'), 'x');
  await fs.writeFile(path.join(s.out, 'desktop.ini'), 'x');
  await fs.writeFile(path.join(s.out, 'build-report.json'), '{}');
  await fs.mkdir(path.join(s.out, '.hidden'));
  await fs.writeFile(path.join(s.out, '.hidden', 'x'), 'x');
  await fs.mkdir(path.join(s.out, '.well-known'));
  await fs.writeFile(path.join(s.out, '.well-known', 'a.txt'), 'x');
  const { files, skipped } = await collectFiles(s.out);
  assert.equal(files.length, base.files.length);
  assert.equal(skipped.length, baseSkipped + 6);
  const dest = path.join(s.zipDir, 'lib.zip');
  await writeZip(files, dest);
  const names = [...readZip(await fs.readFile(dest)).keys()];
  for (const bad of ['.DS_Store', 'Thumbs.db', 'desktop.ini', 'build-report.json', '.hidden/x', '.well-known/a.txt']) assert.ok(!names.includes(bad), bad);
  // at the pack level a build-report.json in dist is an environment error
  const r = await s.run();
  assert.equal(r.code, 2);
  await fs.rm(path.join(s.out, 'build-report.json'));
  const r2 = await s.run();
  assert.equal(r2.code, 0);
  assert.ok(s.logs.some((l) => l.includes(`service files skipped: ${baseSkipped + 5}`)), s.logs.join('\n'));
});

test('symbolic links are skipped with a warning', async (t) => {
  const s = await setup();
  try {
    await fs.symlink(path.join(s.out, 'index.html'), path.join(s.out, 'link.html'));
  } catch {
    return t.skip('symlink is unavailable');
  }
  const r = await s.run();
  assert.equal(r.code, 0);
  assert.ok(r.warnings.some((w) => w.includes('link.html')));
  assert.ok(!readZip(await fs.readFile(s.zipFile)).has('link.html'));
});

test('atomicity: a write failure leaves the old archive intact, no tmp left', async () => {
  const s = await setup();
  const old = Buffer.from('OLD-MARKER');
  await fs.writeFile(s.zipFile, old);
  const failing = async (files, dest) => {
    await fs.writeFile(`${dest}.tmp-${process.pid}`, 'partial');
    throw new Error('disk full');
  };
  const r = await s.run({ writeZip: failing });
  assert.equal(r.code, 4);
  assert.ok((await fs.readFile(s.zipFile)).equals(old));
  // the real writeZip failing mid-write (the file disappeared)
  const { files } = await collectFiles(s.out);
  const broken = [...files, { abs: path.join(s.out, 'нет-такого'), rel: 'zzz', size: 1 }];
  await assert.rejects(writeZip(broken, s.zipFile));
  assert.ok((await fs.readFile(s.zipFile)).equals(old));
  assert.deepEqual((await fs.readdir(s.zipDir)).filter((n) => n.includes('.tmp-')), []);
  // successful replacement
  assert.equal((await s.run()).code, 0);
  assert.ok(readZip(await fs.readFile(s.zipFile)).has('index.html'));
  assert.deepEqual((await fs.readdir(s.zipDir)).filter((n) => n.includes('.tmp-')), []);
});

test('reproducibility: two calls give identical bytes', async () => {
  const s = await setup();
  assert.equal((await s.run()).code, 0);
  const a = await fs.readFile(s.zipFile);
  await fs.rm(s.zipFile);
  assert.equal((await s.run()).code, 0);
  assert.ok(a.equals(await fs.readFile(s.zipFile)));
});

test('limits: warnings and --strict', async () => {
  const s = await setup();
  let r = await s.run({ limits: { dashboardMaxFiles: 2 } });
  assert.equal(r.code, 0);
  assert.ok(s.logs.some((l) => l.includes('wrangler pages deploy')));
  r = await s.run({ limits: { dashboardMaxFiles: 2 }, argv: ['--strict'] });
  assert.equal(r.code, 0, '>1000 in strict is only a warning');

  for (const limits of [{ wranglerMaxFiles: 3 }, { maxFileBytes: 10 }]) {
    s.logs.length = 0;
    r = await s.run({ limits });
    assert.equal(r.code, 0);
    assert.ok(s.logs.some((l) => l.startsWith('[pack] WARNING: ')));
    assert.ok(!s.logs.some((l) => l.includes('WARNING: WARNING') || l.includes('[pack] [pack]')));
    const before = await fs.readFile(s.zipFile);
    await fs.writeFile(s.zipFile, 'OLD');
    r = await s.run({ limits, argv: ['--strict'] });
    assert.equal(r.code, 3);
    assert.equal(await fs.readFile(s.zipFile, 'utf8'), 'OLD');
    await fs.rm(s.zipFile);
    r = await s.run({ limits, argv: ['--strict'] });
    assert.equal(r.code, 3);
    await assert.rejects(fs.stat(s.zipFile));
    assert.ok(before.length > 3);
  }
  // PACK_STRICT=1
  const s2 = await setup({ PACK_STRICT: '1' });
  assert.equal((await s2.run({ limits: { wranglerMaxFiles: 3 } })).code, 3);
});

test('BASE_PATH != / gives a warning', async () => {
  const s = await setup({ BASE_PATH: '/wiki/' });
  const r = await s.run();
  assert.equal(r.code, 0);
  assert.ok(r.warnings.some((w) => w.includes('BASE_PATH')));
});

test('environment and argument errors -> code 2', async () => {
  const s = await setup();
  const spawn = recorder();
  const chk = async (opts, re) => {
    s.logs.length = 0;
    const r = await s.run({ spawn, ...opts });
    assert.equal(r.code, 2, s.logs.join('\n'));
    if (re) assert.match(s.logs.join('\n'), re);
  };
  await chk({ env: { ...s.env, CONTENT_DIR: path.join(s.fx.root, 'nope') } }, /CONTENT_DIR not found/);
  await chk({ env: { ...s.env, REPORT_FILE: path.join(s.out, 'r.json') } }, /REPORT_FILE/);
  await chk({ env: { ...s.env, ZIP_FILE: path.join(s.out, 'x.zip') } }, /ZIP_FILE/);
  await chk({ env: { ...s.env, ZIP_FILE: path.join(s.zipDir, 'нет', 'x.zip') } }, /directory for ZIP_FILE does not exist/);
  await chk({ argv: ['--bogus'] }, /unknown flag/);
  assert.equal(spawn.calls.length, 0);
  // empty dist: no index.html -> 2
  const empty = await tmpDir();
  await chk({ env: { ...s.env, OUT_DIR: empty } });
  assert.deepEqual(spawn.calls.map((c) => c.step), ['build', 'verify']);
});

test('--help -> code 0', async () => {
  const logs = [];
  const r = await pack({ argv: ['--help'], log: (m) => logs.push(m), spawn: () => assert.fail('spawn must not be called') });
  assert.equal(r.code, 0);
  assert.match(logs.join('\n'), /--no-build/);
});

test('pack: empty EXCLUDE prints a warning (exit 0), non-empty EXCLUDE does not; patterns are never printed', async () => {
  let s = await setup({ EXCLUDE: '' });
  let r = await s.run();
  assert.equal(r.code, 0, s.logs.join('\n'));
  assert.ok(s.logs.some((l) => l.includes('EXCLUDE is empty: all pages will be published')));
  assert.ok(r.warnings.some((w) => w.includes('EXCLUDE is empty')));
  s = await setup({ EXCLUDE: 'Secret-*.md' });
  r = await s.run();
  assert.equal(r.code, 0, s.logs.join('\n'));
  assert.ok(!s.logs.some((l) => l.includes('EXCLUDE is empty')));
  assert.ok(!s.logs.some((l) => l.includes('Secret-*')));
  // service globs alone do not count as user patterns
  s = await setup({ EXCLUDE: 'node_modules/**' });
  r = await s.run();
  assert.ok(s.logs.some((l) => l.includes('EXCLUDE is empty')));
});

test('step failure -> code 1, old archive intact', async () => {
  const s = await setup();
  await fs.writeFile(s.zipFile, 'OLD');
  let r = await s.run({ spawn: recorder({ status: 1, signal: null }) });
  assert.equal(r.code, 1);
  assert.match(s.logs.join('\n'), /step build \(code 1\)/);
  assert.equal(await fs.readFile(s.zipFile, 'utf8'), 'OLD');

  s.logs.length = 0;
  r = await s.run({ spawn: recorder({ status: null, signal: 'SIGTERM' }) });
  assert.equal(r.code, 1);
  assert.match(s.logs.join('\n'), /interrupted by signal SIGTERM/);

  // smoke fails -> a hint about --skip-smoke
  await fs.mkdir(path.join(s.out, 'pagefind'), { recursive: true });
  await fs.writeFile(path.join(s.out, 'pagefind', 'pagefind-entry.json'), '{}');
  s.logs.length = 0;
  r = await s.run({ env: { ...s.env, PAGEFIND: '1' }, spawn: recorder((step) => (step === 'smoke' ? { status: 2, signal: null } : { status: 0, signal: null })) });
  assert.equal(r.code, 1);
  assert.match(s.logs.join('\n'), /step smoke \(code 2\)[\s\S]*--skip-smoke[\s\S]*SMOKE_QUERY/);
  assert.equal(await fs.readFile(s.zipFile, 'utf8'), 'OLD');
});

test('step order, --no-build and smoke conditions', async () => {
  const s = await setup();
  let sp = recorder();
  assert.equal((await s.run({ spawn: sp })).code, 0);
  assert.deepEqual(sp.calls.map((c) => c.step), ['build', 'verify']); // PAGEFIND=0 -> smoke skipped
  assert.ok(s.logs.some((l) => l.includes('smoke skipped (PAGEFIND=0)')));
  assert.equal(sp.calls[0].opts.env.OUT_DIR, s.out);

  sp = recorder();
  await s.run({ spawn: sp, argv: ['--no-build'] });
  assert.deepEqual(sp.calls.map((c) => c.step), ['verify']);

  // PAGEFIND is on but there is no pagefind-entry.json
  const env = { ...s.env, PAGEFIND: '1' };
  s.logs.length = 0;
  sp = recorder();
  await s.run({ spawn: sp, env });
  assert.deepEqual(sp.calls.map((c) => c.step), ['build', 'verify']);
  assert.ok(s.logs.some((l) => l.includes('smoke skipped:')));

  // an index exists -> smoke --generic
  await fs.mkdir(path.join(s.out, 'pagefind'), { recursive: true });
  await fs.writeFile(path.join(s.out, 'pagefind', 'pagefind-entry.json'), '{}');
  sp = recorder();
  await s.run({ spawn: sp, env });
  assert.deepEqual(sp.calls.map((c) => c.step), ['build', 'verify', 'smoke']);
  assert.deepEqual(sp.calls[2].args, ['--generic']);

  // --skip-smoke
  sp = recorder();
  await s.run({ spawn: sp, env, argv: ['--skip-smoke'] });
  assert.deepEqual(sp.calls.map((c) => c.step), ['build', 'verify']);
});

test('integration: real build and verify (PAGEFIND=0) -> zip', async () => {
  const root = await tmpDir();
  const content = path.join(root, 'content');
  await fs.cp(FIXTURES, content, { recursive: true });
  const zipFile = path.join(root, 'out.zip');
  const logs = [];
  const r = await pack({
    cwd: root,
    log: (m) => logs.push(m),
    env: {
      ...process.env,
      CONTENT_DIR: content,
      OUT_DIR: path.join(root, 'dist'),
      REPORT_FILE: path.join(root, 'report.json'),
      ZIP_FILE: zipFile,
      BASE_PATH: '/',
      PAGEFIND: '0',
    },
  });
  assert.equal(r.code, 0, logs.join('\n'));
  const zip = readZip(await fs.readFile(zipFile));
  assert.ok(zip.has('index.html') && zip.has('404.html') && zip.has('assets/app.js'));
  assert.ok(![...zip.keys()].some((n) => n.includes('report') || n.includes('wiki-site-build')));
});

test('crc32 and writeZip limits', async () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  assert.equal(crc32(Buffer.alloc(0)), 0);
  const dir = await tmpDir();
  const dest = path.join(dir, 'x.zip');
  await assert.rejects(writeZip([{ abs: path.join(dir, 'a'), rel: 'я'.repeat(40000), size: 1 }], dest), /65535/);
  await assert.rejects(writeZip([{ abs: path.join(dir, 'a'), rel: 'a', size: 0xffffffff }], dest), /4 GB/);
  await assert.rejects(fs.stat(dest));
  // an empty file and incompressible data -> store
  await fs.writeFile(path.join(dir, 'empty'), '');
  await fs.writeFile(path.join(dir, 'rnd'), Buffer.from(Array.from({ length: 64 }, (_, i) => (i * 97 + 13) & 0xff)));
  await writeZip([{ abs: path.join(dir, 'empty'), rel: 'empty', size: 0 }, { abs: path.join(dir, 'rnd'), rel: 'rnd', size: 64 }], dest);
  const z = readZip(await fs.readFile(dest));
  assert.equal(z.get('empty').method, 0);
  assert.equal(z.get('rnd').method, 0);
});

test('smoke: generic mode works on a fixture build without hard-coded queries (SMOKE_QUERY, search(null), empty index)', { timeout: 120000 }, async () => {
  const fx = await buildFixture({ env: { PAGEFIND: '1' } });
  const env = { ...process.env, CONTENT_DIR: fx.contentDir, OUT_DIR: fx.config.outDir, BASE_PATH: fx.config.basePath, REPORT_FILE: fx.config.reportFile };
  const smoke = (extra = {}, args = ['--generic']) => spawnSync(process.execPath, [path.join(fx.config.siteRoot, 'build/smoke-search.mjs'), ...args], { env: { ...env, ...extra }, encoding: 'utf8' });
  let r = smoke({ SMOKE_QUERY: '' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /search\(null\) results=\d+/);
  assert.ok(!/postgres/i.test(r.stdout));
  r = smoke({ SMOKE_QUERY: 'java' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /SMOKE_QUERY results=[1-9]/);
  r = smoke({ SMOKE_QUERY: 'zzzqqqxxx' });
  assert.equal(r.status, 2);
  // no index: a deliberate failure with a hint
  const empty = await buildFixture({ copy: false, env: { PAGEFIND: '1' } });
  r = spawnSync(process.execPath, [path.join(fx.config.siteRoot, 'build/smoke-search.mjs'), '--generic'], {
    env: { ...env, OUT_DIR: empty.config.outDir },
    encoding: 'utf8',
  });
  assert.equal(r.status, 2);
  assert.match(r.stdout, /--skip-smoke \/ set SMOKE_QUERY/);
});

test('pack: empty OWN_WIKIS and external wiki links in the report -> [pack] WARNING with a number; OWN_WIKIS set -> none', async () => {
  const s = await setup({ OWN_WIKIS: '' });
  const report = JSON.parse(await fs.readFile(s.fx.config.reportFile, 'utf8'));
  await fs.writeFile(s.fx.config.reportFile, JSON.stringify({ ...report, externalWikiLinks: 7 }));
  const r = await s.run();
  assert.equal(r.code, 0, s.logs.join('\n'));
  assert.ok(r.warnings.some((w) => w.startsWith('OWN_WIKIS is empty but 7 GitHub wiki links')), r.warnings.join('\n'));
  assert.ok(s.logs.some((l) => l.startsWith('[pack] WARNING: OWN_WIKIS is empty but 7 ')));
  // --no-build: the warning reads the existing report and says so
  const rn = await s.run({ argv: ['--no-build'] });
  assert.ok(rn.warnings.some((w) => w.startsWith('OWN_WIKIS is empty but 7 GitHub wiki links were found (from the existing report);')), rn.warnings.join('\n'));
  assert.ok(!r.warnings.some((w) => w.includes('existing report')));
  // no external links -> no warning
  await fs.writeFile(s.fx.config.reportFile, JSON.stringify({ ...report, externalWikiLinks: 0 }));
  const r0 = await s.run();
  assert.ok(!r0.warnings.some((w) => w.includes('OWN_WIKIS')));
  // OWN_WIKIS set -> no warning even with a non-zero counter in the report
  const s2 = await setup();
  await fs.writeFile(s2.fx.config.reportFile, JSON.stringify({ ...report, externalWikiLinks: 7 }));
  assert.ok(!(await s2.run()).warnings.some((w) => w.includes('OWN_WIKIS')));
});

test('smoke: --generic together with query=slug cases is an error (exit 2)', { timeout: 60000 }, async () => {
  const fx = await buildFixture({ env: { PAGEFIND: '0' } });
  const env = { ...process.env, CONTENT_DIR: fx.contentDir, OUT_DIR: fx.config.outDir, REPORT_FILE: fx.config.reportFile };
  const r = spawnSync(process.execPath, [path.join(fx.config.siteRoot, 'build/smoke-search.mjs'), '--generic', 'java=java-core'], { env, encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /--generic cannot be combined with query=slug/);
});
