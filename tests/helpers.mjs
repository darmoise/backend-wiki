import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after } from 'node:test';
import { loadConfig } from '../build/config.mjs';
import { build } from '../build/build.mjs';

export const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'content');

const created = [];
// Temporary directories are removed after the file's tests.
after(async () => {
  await Promise.all(created.map((d) => fs.rm(d, { recursive: true, force: true })));
});

export async function tmpDir(prefix = 'wiki-site-test-') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  created.push(dir);
  return dir;
}

/** Copies the fixtures into a temporary CONTENT_DIR and builds the site (without Pagefind). */
export async function buildFixture({ env = {}, prepare, copy = true, log = () => {} } = {}) {
  const root = await tmpDir();
  const contentDir = path.join(root, 'content');
  await fs.mkdir(contentDir, { recursive: true });
  if (copy) await fs.cp(FIXTURES, contentDir, { recursive: true });
  if (prepare) await prepare(contentDir);
  const config = loadConfig(
    { CONTENT_DIR: contentDir, OUT_DIR: path.join(root, 'dist'), BASE_PATH: '/backend-wiki/', PAGEFIND: '0', REPORT_FILE: path.join(root, 'build-report.json'), OWN_WIKIS: 'example-owner/example-wiki,example-owner/other-wiki', ...env },
    root,
  );
  const report = await build(config, { log });
  return { root, contentDir, config, report, read: (p) => fs.readFile(path.join(config.outDir, p), 'utf8') };
}

export const warningsOf = (report, category) => report.warnings.filter((w) => w.category === category);
