import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Package root of the site (the directory containing package.json). */
export const SITE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Service globs that are never published. User patterns come only from the EXCLUDE variable
 * (comma-separated globs; empty string = exclude nothing except service directories),
 * so by default ALL content pages are published.
 */
export const DEFAULT_EXCLUDE = [
  'site-generator/**',
  'node_modules/**',
  '.git/**',
  '.github/**',
  '.idea/**',
  'dist/**',
];

/** Number of user-supplied EXCLUDE patterns (service globs are not counted). */
export function userExcludeCount(config) {
  return config.exclude.filter((p) => !DEFAULT_EXCLUDE.includes(p)).length;
}

/** Directories the builder never enters, at any depth... */
export const ALWAYS_EXCLUDE_ANY_DEPTH = ['node_modules', '.git'];
/** ...and only at the root of the content directory. */
export const ALWAYS_EXCLUDE_ROOT_ONLY = ['.github', '.idea', 'dist', 'site-generator'];

/** Slugs reserved by the site's service pages/directories. */
export const RESERVED_SLUGS = ['toc', 'assets', 'pagefind'];

export function normalizeBasePath(value) {
  let p = (value ?? '/').trim();
  if (!p.startsWith('/')) p = '/' + p;
  if (!p.endsWith('/')) p += '/';
  p = p.replace(/\/{2,}/g, '/');
  if (!/^\/(?:[\w\-./]*\/)?$/.test(p)) {
    throw new Error(`BASE_PATH is invalid: "${value}" (allowed: Latin letters, digits, _ - . and /; example: / or /wiki/)`);
  }
  return p;
}

function list(value) {
  return value.split(',').map((s) => s.trim()).filter(Boolean);
}

/**
 * Configuration from environment variables.
 *  CONTENT_DIR  directory with .md files (default ../wiki relative to cwd = project root)
 *  BASE_PATH    URL prefix (default /)
 *  SITE_TITLE   site title
 *  OWN_WIKIS    comma-separated owner/repo list; links to their wikis are rewritten to internal ones
 *  EXCLUDE      comma-separated exclusion globs (empty = nothing except service directories)
 *  REPORT_FILE  build report path (outside OUT_DIR; default ./build-report.json)
 *  OUT_DIR      output directory (default dist)
 *  PAGEFIND=0   skip indexing
 */
export function loadConfig(env = process.env, cwd = process.cwd()) {
  return {
    siteRoot: SITE_ROOT,
    contentDir: path.resolve(cwd, env.CONTENT_DIR ?? '../wiki'),
    outDir: path.resolve(cwd, env.OUT_DIR ?? path.join(SITE_ROOT, 'dist')),
    basePath: normalizeBasePath(env.BASE_PATH),
    siteTitle: env.SITE_TITLE || 'Wiki',
    ownWikis: env.OWN_WIKIS !== undefined ? list(env.OWN_WIKIS) : [],
    exclude: env.EXCLUDE !== undefined ? list(env.EXCLUDE) : DEFAULT_EXCLUDE,
    // The build report contains excluded file names and absolute paths: it is written OUTSIDE the public OUT_DIR.
    reportFile: path.resolve(cwd, env.REPORT_FILE ?? path.join(SITE_ROOT, 'build-report.json')),
    pagefind: env.PAGEFIND !== '0',
  };
}
