import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { buildCsp } from '../build/csp.mjs';
import { buildFixture, FIXTURES, tmpDir } from './helpers.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFile(path.join(ROOT, p), 'utf8');
const CSP = buildCsp();

/** Body of a `location ... {` block by name (up to the matching brace; nested { } are handled). */
function block(src, header) {
  const start = src.indexOf(header);
  assert.ok(start >= 0, `no block ${header}`);
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error('no closing brace');
}

/** Config without comments. */
const code = (text) => text.replace(/^\s*#.*$/gm, '');

const noSecrets = (text, name) => assert.ok(!/sk-[A-Za-z0-9]{16,}|[a-z0-9]{2,6}_sk_[A-Za-z0-9]{16,}|Bearer\s+\S{8,}/.test(text), `${name}: key in the config`);

test('CSP in configs matches the generator: no unsafe-inline/unsafe-eval', async () => {
  for (const f of ['deploy/Caddyfile.example', 'deploy/nginx.conf.example']) {
    const src = await read(f);
    assert.ok(src.includes(`"${CSP}"`), `${f}: CSP header`);
    assert.ok(!/unsafe-inline/.test(src), f);
    assert.ok(!/'unsafe-eval'/.test(src), f);
    assert.ok(src.includes('microphone=(self)'), f);
    assert.ok(src.includes('X-Content-Type-Options') && src.includes('Referrer-Policy'));
    noSecrets(src, f);
  }
});

test('template meta CSP = header without frame-ancestors', async () => {
  const { read: readOut } = await buildFixture();
  const html = await readOut('java-core/index.html');
  const meta = /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)[1].replace(/&#39;|&apos;/g, "'");
  const norm = (s) => s.split('; ').filter((d) => !d.startsWith('frame-ancestors')).join('; ');
  assert.equal(meta, norm(CSP));
});

test('Caddyfile: /llm/ via handle, header stripping, SSE, body limit, no encode and no log', async () => {
  const src = await read('deploy/Caddyfile.example');
  assert.ok(/^\s*handle \/llm\/\* \{/m.test(src));
  assert.ok(!/handle_path/.test(src.replace(/#.*$/gm, '')), 'handle_path strips the prefix');
  const llm = block(src, 'handle /llm/* {');
  assert.ok(llm.includes('log_skip'));
  assert.ok(/request_body \{\s*max_size 1MB/.test(llm));
  assert.ok(llm.includes('path /llm/v1/chat/completions') && llm.includes('path /llm/v1/models'));
  assert.ok(/method POST/.test(llm) && /method GET/.test(llm));
  assert.ok(llm.includes('respond "Method Not Allowed" 405') && llm.includes('respond "Not Found" 404'));
  const up = block(src, '(llm_upstream) {');
  for (const h of ['-Origin', '-Referer', '-Cookie', '-X-Forwarded-For', '-X-Forwarded-Proto', '-X-Forwarded-Host', '-Forwarded', '-X-Real-IP']) {
    assert.ok(up.includes(`header_up ${h}\n`), h);
  }
  assert.ok(up.includes('header_up Host {upstream_hostport}'));
  assert.ok(up.includes('flush_interval -1'));
  assert.ok(up.includes('uri replace /llm/v1 /v1'));
  assert.ok(up.includes('reverse_proxy https://router.example.com'));
  assert.ok(!/tls_insecure_skip_verify/.test(src));
  assert.ok(/encode @compress zstd gzip/.test(src) && /@compress not path \/llm\/\*/.test(src));
  assert.ok(!/log \{\s*output discard/.test(src));
  assert.ok(src.includes('rewrite * /404.html'));
  assert.ok(src.includes('Cache-Control') && !/immutable/.test(code(src)));
});

test('nginx: proxy for two paths only, upstream TLS check, headers in every location', async () => {
  const src = await read('deploy/nginx.conf.example');
  assert.ok(/limit_req_zone \$binary_remote_addr zone=llm:\d+m rate=30r\/m;/.test(src));
  assert.ok(src.includes('client_max_body_size 1m;'));
  assert.ok(!src.includes('$proxy_add_x_forwarded_for'));
  assert.ok(!/disable_symlinks/.test(code(src)));
  const chat = block(src, 'location = /llm/v1/chat/completions {');
  const models = block(src, 'location = /llm/v1/models {');
  assert.ok(chat.includes('if ($request_method != POST) { return 405; }'));
  assert.ok(models.includes('if ($request_method != GET) { return 405; }'));
  assert.ok(chat.includes('proxy_pass https://$llm_upstream/v1/chat/completions;'));
  assert.ok(models.includes('proxy_pass https://$llm_upstream/v1/models;'));
  assert.ok(src.includes('resolver '));
  for (const [name, b] of [['chat', chat], ['models', models]]) {
    for (const d of [
      'access_log off;', 'limit_req zone=llm', 'proxy_buffering off;', 'proxy_cache off;', 'gzip off;', 'proxy_http_version 1.1;',
      'proxy_read_timeout 300s;', 'proxy_ssl_server_name on;', 'proxy_ssl_name router.example.com;', 'proxy_ssl_verify on;',
      'proxy_ssl_trusted_certificate /etc/ssl/certs/ca-certificates.crt;', 'proxy_ssl_verify_depth 3;',
      'proxy_set_header Host router.example.com;',
      ...['Origin', 'Referer', 'Cookie', 'X-Forwarded-For', 'X-Forwarded-Proto', 'X-Forwarded-Host', 'Forwarded', 'X-Real-IP'].map((h) => `proxy_set_header ${h} "";`),
    ]) {
      assert.ok(b.includes(d), `${name}: ${d}`);
    }
  }
  assert.ok(/location \/llm\/ \{ return 404; \}/.test(src));
  assert.ok(!/proxy_ssl_verify off/.test(src));
});

test('systemd unit/timer and cron', async () => {
  const svc = await read('deploy/backend-wiki-update.service');
  assert.ok(/^Type=oneshot$/m.test(svc) && /^User=\w+/m.test(svc) && /^WorkingDirectory=/m.test(svc));
  assert.ok(/^Environment=CONTENT_DIR=/m.test(svc) && /^Environment=BASE_PATH=\/$/m.test(svc));
  const timer = await read('deploy/backend-wiki-update.timer');
  assert.ok(/^OnBootSec=2min$/m.test(timer) && /^OnUnitActiveSec=15min$/m.test(timer) && /^Persistent=true$/m.test(timer));
  const cron = await read('deploy/cron.example');
  assert.ok(/\*\/15 \* \* \* \* .*scripts\/update\.sh/.test(cron));
  assert.ok(!/^[^#\n]*flock/m.test(cron), 'an external flock on the same lock breaks update.sh');
  for (const f of ['deploy/backend-wiki-update.service', 'deploy/webhook.md', 'deploy/README.md', 'scripts/update.sh', 'scripts/init.sh', 'scripts/check-llm-cors.sh']) noSecrets(await read(f), f);
});

test('scripts: bash syntax, lock in the project directory, no key accepted', async () => {
  for (const f of ['scripts/init.sh', 'scripts/update.sh', 'scripts/check-llm-cors.sh']) {
    const r = spawnSync('bash', ['-n', path.join(ROOT, f)], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${f}: ${r.stderr}`);
  }
  const upd = await read('scripts/update.sh');
  assert.ok(upd.includes('set -euo pipefail') && upd.includes('"$APP_DIR/.update.lock"') && upd.includes('flock -n 9'));
  assert.ok(upd.includes('mv -T current.tmp current') && upd.includes('ln -sfn'));
  assert.ok(upd.includes('--ff-only'));
  assert.ok((await read('.gitignore')).split('\n').includes('.update.lock'));
  const cors = await read('scripts/check-llm-cors.sh');
  assert.ok(!/API_KEY|Bearer|\bAuthorization:/i.test(cors.replace(/authorization,content-type|authorization/gi, '')), 'no key is accepted');
  assert.ok(cors.includes('--max-time 10') && !/\s-k\s|--insecure/.test(cors));
});

// ---- check-llm-cors.sh against a local fake router ----
function fakeRouter(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler).listen(0, '127.0.0.1', () => resolve(srv));
  });
}
// Asynchronous: the fake router lives in this same process, spawnSync would block its event loop.
function runCors(base, origin) {
  return new Promise((resolve) => {
    const p = spawn('bash', [path.join(ROOT, 'scripts/check-llm-cors.sh'), base, origin]);
    let stdout = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.on('close', (status) => resolve({ status, stdout }));
  });
}
const ORIGIN = 'https://wiki.example.com';

test('check-llm-cors.sh: PASS with correct CORS; WARN without Expose-Headers', async () => {
  const srv = await fakeRouter((req, res) => {
    res.writeHead(204, {
      'access-control-allow-origin': ORIGIN, vary: 'Origin', 'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'Authorization, Content-Type',
    });
    res.end();
  });
  try {
    const r = await runCors(`http://127.0.0.1:${srv.address().port}/v1`, ORIGIN);
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /RESULT: PASS/);
    assert.match(r.stdout, /WARN/);
  } finally { srv.close(); }
});

test('check-llm-cors.sh: 403 without ACAO yields FAIL', async () => {
  const srv = await fakeRouter((req, res) => { res.writeHead(403, { vary: 'Origin' }); res.end(); });
  try {
    const r = await runCors(`http://127.0.0.1:${srv.address().port}/v1`, ORIGIN);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /FAIL status 403/);
    assert.match(r.stdout, /RESULT: FAIL/);
  } finally { srv.close(); }
});

test('check-llm-cors.sh: Allow-Headers: * does not cover Authorization', async () => {
  const srv = await fakeRouter((req, res) => {
    res.writeHead(204, { 'access-control-allow-origin': ORIGIN, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': '*', 'access-control-expose-headers': 'Retry-After' });
    res.end();
  });
  try {
    const r = await runCors(`http://127.0.0.1:${srv.address().port}/v1`, ORIGIN);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /\* does not cover Authorization/);
    assert.match(r.stdout, /PASS Allow-Headers includes content-type/);
  } finally { srv.close(); }
});

// ---- update.sh on a temporary copy ----
async function makeApp() {
  const app = await tmpDir('bw-app-');
  for (const d of ['build', 'site', 'config', 'scripts']) await fs.cp(path.join(ROOT, d), path.join(app, d), { recursive: true });
  await fs.copyFile(path.join(ROOT, 'package.json'), path.join(app, 'package.json'));
  await fs.symlink(path.join(ROOT, 'node_modules'), path.join(app, 'node_modules'));
  const wiki = path.join(app, '..', `${path.basename(app)}-wiki`);
  await fs.cp(FIXTURES, wiki, { recursive: true });
  return { app, wiki };
}
function runUpdate(app, wiki, env = {}, args = []) {
  return spawnSync('bash', [path.join(app, 'scripts/update.sh'), ...args], {
    cwd: app,
    encoding: 'utf8',
    env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: app, APP_DIR: app, CONTENT_DIR: wiki, SKIP_PULL: '1', ...env },
  });
}
const allReleaseFiles = async (app) => (await fs.readdir(path.join(app, 'releases'))).sort();
const releases = async (app) => (await allReleaseFiles(app)).filter((n) => !n.endsWith('.report.json') && !n.endsWith('.buildkey'));

test('update.sh: release, atomic current, skip without changes, --force, retention, verify failure', { timeout: 240000 }, async () => {
  const { app, wiki } = await makeApp();
  try {
    let r = runUpdate(app, wiki, { WIKI_SHA: 'aaa1111', APP_SHA: 'bbb2222' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const first = await releases(app);
    assert.equal(first.length, 1);
    assert.match(first[0], /^\d{8}T\d{6}Z-aaa1111-bbb2222$/);
    assert.equal(await fs.readlink(path.join(app, 'current')), `releases/${first[0]}`);
    assert.ok((await fs.stat(path.join(app, 'current', 'index.html'))).isFile());
    assert.ok((await fs.stat(path.join(app, 'current', 'assets', 'vocab.json'))).isFile());
    await assert.rejects(fs.stat(path.join(app, 'current.tmp')));

    // same sha -> skip
    r = runUpdate(app, wiki, { WIKI_SHA: 'aaa1111', APP_SHA: 'bbb2222' });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /no changes/);
    assert.equal((await releases(app)).length, 1);

    // the wiki sha changed -> a new release; KEEP=2 keeps the last two
    await new Promise((res) => setTimeout(res, 1100));
    r = runUpdate(app, wiki, { WIKI_SHA: 'ccc3333', APP_SHA: 'bbb2222', KEEP_RELEASES: '2' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    await new Promise((res) => setTimeout(res, 1100));
    r = runUpdate(app, wiki, { WIKI_SHA: 'ddd4444', APP_SHA: 'bbb2222', KEEP_RELEASES: '2' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const kept = await releases(app);
    assert.equal(kept.length, 2);
    assert.ok(!kept.some((n) => n.includes('aaa1111')), 'the old release is removed');
    assert.equal(await fs.readlink(path.join(app, 'current')), `releases/${kept[1]}`);
    assert.ok(kept[1].includes('ddd4444'));

    // --force rebuilds with the same sha
    await new Promise((res) => setTimeout(res, 1100));
    r = runUpdate(app, wiki, { WIKI_SHA: 'ddd4444', APP_SHA: 'bbb2222', KEEP_RELEASES: '2' }, ['--force']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal((await releases(app)).length, 2);

    // broken content: no pages -> the search check fails, current does not change, the release is marked .failed
    const before = await fs.readlink(path.join(app, 'current'));
    await fs.rm(wiki, { recursive: true });
    await fs.mkdir(wiki);
    await new Promise((res) => setTimeout(res, 1100));
    r = runUpdate(app, wiki, { WIKI_SHA: 'eee5555', APP_SHA: 'bbb2222', KEEP_RELEASES: '2' });
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /current is unchanged/);
    assert.equal(await fs.readlink(path.join(app, 'current')), before);
    assert.ok((await releases(app)).some((n) => n.endsWith('.failed')));
  } finally {
    await fs.rm(`${app}-wiki`, { recursive: true, force: true });
  }
});

test('update.sh: a busy lock -> exit with code 0 and a message', { timeout: 60000 }, async () => {
  const { app, wiki } = await makeApp();
  const holder = spawn('flock', ['-n', path.join(app, '.update.lock'), 'sleep', '20']);
  try {
    await new Promise((res) => setTimeout(res, 500));
    const r = runUpdate(app, wiki, { WIKI_SHA: 'a', APP_SHA: 'b' });
    assert.equal(r.status, 0);
    assert.match(r.stdout, /already in progress/);
    await assert.rejects(fs.stat(path.join(app, 'releases')));
  } finally {
    holder.kill();
    await fs.rm(`${app}-wiki`, { recursive: true, force: true });
  }
});

test('build service files are blocked in the configs; nginx has no add_header inside location', async () => {
  const caddy = await read('deploy/Caddyfile.example');
  assert.ok(/@hidden path \/build-report\.json \/\.wiki-site-build/.test(caddy) && /handle @hidden \{\s*respond "Not Found" 404/.test(caddy));
  const ng = await read('deploy/nginx.conf.example');
  assert.ok(ng.includes('location = /build-report.json { return 404; }') && ng.includes('location = /.wiki-site-build { return 404; }'));
  // add_header in a location cancels the ones inherited from server: allowed only at the server level
  for (const loc of ['location = /llm/v1/chat/completions {', 'location = /llm/v1/models {', 'location / {']) assert.ok(!/add_header/.test(block(ng, loc)), loc);
  assert.ok(!/X-Accel-Buffering/.test(code(ng)));
  assert.ok(/listen 443 ssl;/.test(ng) && ng.includes('ssl_certificate ') && /listen 443 ssl http2;/.test(ng), 'the certbot order and the variant for old nginx are described');
  assert.ok(ng.includes('certbot certonly'));
});

test('update.sh: changing SITE_TITLE/OWN_WIKIS triggers a rebuild; report is kept outside the release', { timeout: 120000 }, async () => {
  const { app, wiki } = await makeApp();
  try {
    const env = { WIKI_SHA: 'aaa1111', APP_SHA: 'bbb2222' };
    let r = runUpdate(app, wiki, env);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const [name] = await releases(app);
    assert.ok((await allReleaseFiles(app)).includes(`${name}.report.json`), 'the report is next to the release');
    await assert.rejects(fs.stat(path.join(app, 'releases', name, 'build-report.json')));
    r = runUpdate(app, wiki, env);
    assert.match(r.stdout, /no changes/);
    await new Promise((res) => setTimeout(res, 1100));
    r = runUpdate(app, wiki, { ...env, SITE_TITLE: 'Changed Title' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /no changes/);
    assert.equal((await releases(app)).length, 2);
    const html = await fs.readFile(path.join(app, 'current', 'index.html'), 'utf8');
    assert.ok(html.includes('Changed Title'));
    r = runUpdate(app, wiki, { ...env, SITE_TITLE: 'Changed Title' });
    assert.match(r.stdout, /no changes/);
    await new Promise((res) => setTimeout(res, 1100));
    r = runUpdate(app, wiki, { ...env, SITE_TITLE: 'Changed Title', OWN_WIKIS: 'a/b' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /no changes/, 'changing OWN_WIKIS triggers a rebuild');
  } finally {
    await fs.rm(`${app}-wiki`, { recursive: true, force: true });
  }
});

test('init.sh: WIKI_URL is required when CONTENT_DIR does not exist (exit 2), no built-in default URL', async () => {
  const dir = await tmpDir('bw-init-');
  const env = { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir, CONTENT_DIR: path.join(dir, 'no-wiki') };
  const r = spawnSync('bash', [path.join(ROOT, 'scripts/init.sh')], { cwd: dir, encoding: 'utf8', env });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /WIKI_URL is required \(e\.g\. https:\/\/github\.com\/<owner>\/<repo>\.wiki\.git\)/);
  assert.ok(!/cloning/.test(r.stdout));
  const src = await read('scripts/init.sh');
  assert.ok(!/github\.com\/[^<\s"]+\.wiki\.git/.test(src.replace(/<owner>\/<repo>/g, '')), 'no hard-coded wiki URL');
});

test('init.sh: non-empty CONTENT_DIR that is not a git clone -> clear message (exit 2), nothing is cloned', async () => {
  const dir = await tmpDir('bw-init-');
  const content = path.join(dir, 'plain-dir');
  await fs.mkdir(content);
  await fs.writeFile(path.join(content, 'file.txt'), 'x');
  const env = { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir, CONTENT_DIR: content, WIKI_URL: 'https://example.com/x.wiki.git' };
  const r = spawnSync('bash', [path.join(ROOT, 'scripts/init.sh')], { cwd: dir, encoding: 'utf8', env });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /CONTENT_DIR exists but is not a git clone/);
  assert.ok(!/cloning/.test(r.stdout));
});

test('init.sh: an EMPTY pre-created CONTENT_DIR is accepted and proceeds to the WIKI_URL check', async () => {
  const dir = await tmpDir('bw-init-');
  const content = path.join(dir, 'empty-dir');
  await fs.mkdir(content);
  const env = { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir, CONTENT_DIR: content };
  const r = spawnSync('bash', [path.join(ROOT, 'scripts/init.sh')], { cwd: dir, encoding: 'utf8', env });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /WIKI_URL is required/);
  assert.doesNotMatch(r.stderr, /not a git clone/);
});

test('update.sh: empty EXCLUDE prints a warning (does not fail); with EXCLUDE no warning and patterns are not logged', { timeout: 120000 }, async () => {
  const { app, wiki } = await makeApp();
  try {
    const env = { WIKI_SHA: 'aaa1111', APP_SHA: 'bbb2222' };
    let r = runUpdate(app, wiki, env);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /WARNING: EXCLUDE is empty: all pages will be published/);
    await new Promise((res) => setTimeout(res, 1100));
    r = runUpdate(app, wiki, { ...env, EXCLUDE: 'Secret-*.md', OWN_WIKIS: 'example-owner/example-wiki' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, /EXCLUDE is empty/);
    assert.doesNotMatch(r.stdout, /OWN_WIKIS is empty/);
    assert.match(r.stdout, /EXCLUDE: 1 pattern\(s\)/);
    assert.ok(!r.stdout.includes('Secret-*'));
  } finally {
    await fs.rm(`${app}-wiki`, { recursive: true, force: true });
  }
});
