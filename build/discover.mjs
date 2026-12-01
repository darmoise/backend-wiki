import fs from 'node:fs/promises';
import path from 'node:path';
import picomatch from 'picomatch';
import { ALWAYS_EXCLUDE_ANY_DEPTH, ALWAYS_EXCLUDE_ROOT_ONLY, RESERVED_SLUGS } from './config.mjs';
import { assignSlugs, titleFromPath } from './slug.mjs';

/** Recursively collects relative *.md paths (posix), skipping service directories. */
export async function listMarkdown(contentDir, { skipDirs = [] } = {}) {
  const skip = new Set(skipDirs.map((d) => path.resolve(d)));
  const out = [];
  async function walk(dir, rel) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      const abs = path.join(dir, e.name);
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (ALWAYS_EXCLUDE_ANY_DEPTH.includes(e.name) || (!rel && ALWAYS_EXCLUDE_ROOT_ONLY.includes(e.name)) || skip.has(abs)) continue;
        await walk(abs, r);
      } else if (e.isFile() && /\.md$/i.test(e.name)) {
        out.push(r);
      }
    }
  }
  await walk(path.resolve(contentDir), '');
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function makeExcluder(patterns) {
  if (!patterns.length) return () => false;
  // A pattern without "/" applies to the file name in any directory (like .gitignore): **/<pattern>.
  const normalized = patterns.map((p) => (p.includes('/') ? p.replace(/^\.?\//, '') : `**/${p}`));
  return picomatch(normalized, { dot: true });
}

/**
 * Page discovery.
 * @returns {{ mdTotal:number, pages:object[], excluded:string[], home:object|null }}
 */
export async function discover(config, onWarn = () => {}) {
  const skipDirs = [config.outDir];
  if (config.siteRoot && path.resolve(config.siteRoot) !== path.resolve(config.contentDir)) skipDirs.push(config.siteRoot);
  const all = await listMarkdown(config.contentDir, { skipDirs });
  const isExcluded = makeExcluder(config.exclude);
  const excluded = all.filter((r) => isExcluded(r));
  const kept = all.filter((r) => !isExcluded(r));

  const homeRel = kept.find((r) => r === 'Home.md') ?? null;
  const contentRels = kept.filter((r) => r !== homeRel);

  const hasToc = Boolean(homeRel);
  const reserved = hasToc ? RESERVED_SLUGS : RESERVED_SLUGS.filter((s) => s !== 'toc');
  const slugs = assignSlugs(contentRels, reserved, (rel, base, slug) =>
    onWarn('slug-collision', rel, 0, `${base} -> ${slug}`),
  );

  const pages = contentRels.map((rel) => ({
    rel,
    abs: path.join(config.contentDir, rel),
    title: titleFromPath(rel),
    slug: slugs.get(rel),
    dir: rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '',
  }));
  const home = homeRel ? { rel: homeRel, abs: path.join(config.contentDir, homeRel), title: 'Подробное оглавление' } : null;
  return { mdTotal: all.length, pages, excluded, home };
}
