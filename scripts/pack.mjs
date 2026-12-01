// Builds the site and packs dist into dist.zip for manual upload (Cloudflare Pages Direct Upload etc.).
// Usage: npm run pack [-- --no-build --skip-smoke --strict]   (exactly `npm run pack`, not `npm pack`).
// Exit codes: 0 success; 1 build/verify/smoke failed; 2 environment/arguments; 3 limits in --strict; 4 zip write error; 130 interrupted.
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { loadConfig, SITE_ROOT, userExcludeCount } from '../build/config.mjs';
import {
  collectFiles,
  writeZip as defaultWriteZip,
  formatBytes,
  CF_DASHBOARD_MAX_FILES,
  CF_WRANGLER_MAX_FILES,
  CF_MAX_FILE_BYTES,
} from '../build/zip.mjs';

const STEP_SCRIPTS = {
  build: 'build/build.mjs',
  verify: 'build/verify.mjs',
  smoke: 'build/smoke-search.mjs',
};

const HELP = `Usage: npm run pack [-- flags]   (not to be confused with \`npm pack\`)

Builds the site (build), checks it (verify, smoke --generic) and packs dist into dist.zip.

Flags:
  --no-build     do not run build (pack an existing dist; verify still runs)
  --skip-smoke   do not run the search smoke check
  --strict       exceeding Cloudflare Pages limits (20000 files, 25 MiB per file) is an error (or PACK_STRICT=1)
  --help         this help

Variables: CONTENT_DIR, BASE_PATH, EXCLUDE, OWN_WIKIS, SITE_TITLE, etc. (see README), ZIP_FILE (default: dist.zip in the project root).
Exit codes: 0 success; 1 a build step failed; 2 environment/arguments; 3 limits (--strict); 4 zip write error; 130 interrupted.`;

/** Runs a step as a child process: the same path as in scripts/update.sh. */
function defaultSpawn(step, args, { cwd, env }) {
  const r = spawnSync(process.execPath, [path.join(SITE_ROOT, STEP_SCRIPTS[step]), ...args], { cwd, env, stdio: 'inherit' });
  return { status: r.status, signal: r.signal, error: r.error };
}

const isInside = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
};

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/** Number of external GitHub wiki links from the build report (0 if the report is missing or unreadable). */
async function readExternalWikiLinks(reportFile) {
  try {
    const n = JSON.parse(await fs.readFile(reportFile, 'utf8')).externalWikiLinks;
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

/**
 * @param {object} [o]
 * @param {string[]} [o.argv] flags
 * @param {Record<string,string|undefined>} [o.env]
 * @param {string} [o.cwd]
 * @param {(msg:string)=>void} [o.log]
 * @param {(step:'build'|'verify'|'smoke', args:string[], opts:{cwd:string, env:object}) => {status:number|null, signal:string|null}} [o.spawn]
 * @param {{dashboardMaxFiles?:number, wranglerMaxFiles?:number, maxFileBytes?:number}} [o.limits]
 * @param {typeof defaultWriteZip} [o.writeZip]
 */
export async function pack({ argv = [], env = process.env, cwd = process.cwd(), log = console.log, spawn = defaultSpawn, limits = {}, writeZip = defaultWriteZip } = {}) {
  const warnings = [];
  const say = (m) => log(`[pack] ${m}`);
  const warn = (m) => {
    warnings.push(m);
    say(`WARNING: ${m}`);
  };
  const fail = (code, m) => {
    say(m);
    return { code, files: 0, zipBytes: 0, warnings };
  };
  const lim = {
    dashboardMaxFiles: limits.dashboardMaxFiles ?? CF_DASHBOARD_MAX_FILES,
    wranglerMaxFiles: limits.wranglerMaxFiles ?? CF_WRANGLER_MAX_FILES,
    maxFileBytes: limits.maxFileBytes ?? CF_MAX_FILE_BYTES,
  };

  // Flags
  const known = new Set(['--help', '--no-build', '--skip-smoke', '--strict']);
  for (const a of argv) {
    if (!known.has(a)) return fail(2, `unknown flag: ${a}. Help: npm run pack -- --help`);
  }
  if (argv.includes('--help')) {
    log(HELP);
    return { code: 0, files: 0, zipBytes: 0, warnings };
  }
  const noBuild = argv.includes('--no-build');
  const skipSmoke = argv.includes('--skip-smoke');
  const strict = argv.includes('--strict') || env.PACK_STRICT === '1';

  // Configuration and paths
  let config;
  try {
    config = loadConfig(env, cwd);
  } catch (err) {
    return fail(2, `ERROR: invalid configuration: ${err.message}`);
  }
  if (!(await exists(config.contentDir))) {
    return fail(2, `CONTENT_DIR not found: ${config.contentDir}. Clone the wiki next to the project (../wiki) or set CONTENT_DIR=...`);
  }
  if (isInside(config.reportFile, config.outDir)) {
    return fail(2, `REPORT_FILE (${config.reportFile}) must not be inside OUT_DIR (${config.outDir}): the report would end up in the archive`);
  }
  const zipPath = path.resolve(cwd, env.ZIP_FILE ?? path.join(SITE_ROOT, 'dist.zip'));
  if (isInside(zipPath, config.outDir)) {
    return fail(2, `ZIP_FILE (${zipPath}) must not be inside OUT_DIR (${config.outDir})`);
  }
  try {
    if (!(await fs.stat(path.dirname(zipPath))).isDirectory()) throw new Error('not a directory');
  } catch {
    return fail(2, `directory for ZIP_FILE does not exist: ${path.dirname(zipPath)}`);
  }

  if (userExcludeCount(config) === 0) warn('EXCLUDE is empty: all pages will be published');

  // Steps. Child processes get absolute paths (their cwd = SITE_ROOT, not the caller's cwd).
  const childEnv = { ...env, CONTENT_DIR: config.contentDir, OUT_DIR: config.outDir, REPORT_FILE: config.reportFile };
  const runStep = (step, args = []) => {
    say(`step: ${step}`);
    const r = spawn(step, args, { cwd: SITE_ROOT, env: childEnv });
    if (r.status === 0) return null;
    if (r.error) return `could not start step ${step}: ${r.error.message}. dist.zip was not created/changed`;
    if (r.status === null || r.status === undefined) {
      return `step ${step} was interrupted by signal ${r.signal ?? (r.error ? r.error.message : 'unknown')}. dist.zip was not created/changed`;
    }
    let m = `Build failed at step ${step} (code ${r.status}). dist.zip was not created/changed`;
    if (step === 'smoke') m += '. If your content has no indexed pages, run with --skip-smoke or set SMOKE_QUERY';
    return m;
  };

  let err;
  if (!noBuild && (err = runStep('build'))) return fail(1, err);
  if ((err = runStep('verify'))) return fail(1, err);
  if (config.ownWikis.length === 0) {
    const externalLinks = await readExternalWikiLinks(config.reportFile);
    if (externalLinks > 0) {
      const source = noBuild ? ' (from the existing report)' : '';
      warn(`OWN_WIKIS is empty but ${externalLinks} GitHub wiki links were found${source}; they are treated as external. Set OWN_WIKIS=owner/repo[,owner/repo]`);
    }
  }
  const indexEntry = path.join(config.outDir, 'pagefind', 'pagefind-entry.json');
  if (skipSmoke) warn('smoke skipped (--skip-smoke)');
  else if (!config.pagefind) warn('smoke skipped (PAGEFIND=0)');
  else if (!(await exists(indexEntry))) warn(`smoke skipped: ${indexEntry} not found`);
  else if ((err = runStep('smoke', ['--generic']))) return fail(1, err);

  // Post-checks
  if (!(await exists(path.join(config.outDir, 'index.html')))) return fail(2, `${config.outDir} has no index.html`);
  if (await exists(path.join(config.outDir, 'build-report.json'))) {
    return fail(2, `${config.outDir} contains build-report.json: the report must not be published (set REPORT_FILE outside OUT_DIR)`);
  }
  const { files, skipped } = await collectFiles(config.outDir);
  for (const s of skipped.filter((x) => x.reason === 'symlink')) warn(`symbolic link skipped: ${s.rel}`);
  const skippedService = skipped.filter((x) => x.reason === 'excluded').length;
  if (files.length === 0) return fail(2, `dist has no files (${config.outDir})`);

  // Limits
  const total = files.reduce((s, f) => s + f.size, 0);
  const biggest = files.reduce((m, f) => (f.size > m.size ? f : m), files[0]);
  let limitViolation = false;
  if (files.length > lim.dashboardMaxFiles) {
    warn(`too many files for the dashboard upload (${files.length} > ${lim.dashboardMaxFiles}), use \`wrangler pages deploy dist\``);
  }
  if (files.length > lim.wranglerMaxFiles) {
    limitViolation = true;
    warn(`Cloudflare Pages Free limit exceeded (${lim.wranglerMaxFiles}); paid plans allow 100000 with PAGES_WRANGLER_MAJOR_VERSION=4`);
  }
  const oversize = files.filter((f) => f.size > lim.maxFileBytes);
  if (oversize.length > 0) {
    limitViolation = true;
    const names = oversize.slice(0, 5).map((f) => `${f.rel} (${formatBytes(f.size)})`).join(', ');
    warn(`files larger than ${formatBytes(lim.maxFileBytes)} (Cloudflare Pages limit): ${names}${oversize.length > 5 ? ` and ${oversize.length - 5} more` : ''}`);
  }
  if (config.basePath !== '/') warn(`BASE_PATH=${config.basePath}: Cloudflare Pages at the domain root needs BASE_PATH=/`);
  if (strict && limitViolation) return fail(3, 'Cloudflare Pages limits exceeded (--strict mode), dist.zip was not created/changed');

  // Packing
  let written;
  try {
    written = await writeZip(files, zipPath);
  } catch (e) {
    return fail(4, `ERROR writing ${zipPath}: ${e.message}${e.hint ? `. ${e.hint}` : ''}. The previous archive (if any) is unchanged`);
  }
  const zipBytes = written?.bytes ?? (await fs.stat(zipPath)).size;

  say('done');
  say(`files: ${files.length}; uncompressed size: ${formatBytes(total)}; zip size: ${formatBytes(zipBytes)}`);
  say(`largest file: ${biggest.rel} (${formatBytes(biggest.size)}); service files skipped: ${skippedService}`);
  say(`archive: ${zipPath}`);
  say(`BASE_PATH: ${config.basePath}`);
  say('AI assistant: the default Base URL is /llm/v1 and needs a same-origin proxy (see deploy/); to call an external API directly see README, "Using an external OpenAI-compatible endpoint"');
  say('On Cloudflare Pages without _headers there is no frame-ancestors or other header-only protections; CSP is meta-only');
  return { code: 0, files: files.length, zipBytes, zipPath, warnings };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const r = await pack({ argv: process.argv.slice(2) });
  process.exit(r.code);
}
