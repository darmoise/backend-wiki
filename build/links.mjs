import path from 'node:path';
import { encodePath } from './slug.mjs';

const WIKI_URL = /^https?:\/\/(?:www\.)?github\.com\/([^/?#]+)\/([^/?#]+)\/wiki(?:\/([^?#]*))?(?:\?[^#]*)?(?:#(.*))?$/i;
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

function safeDecode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/**
 * Page index for matching wiki page names.
 * @param {{rel:string, slug:string}[]} pages
 * @param {string[]} excludedRels
 */
export function createResolver({ pages, excludedRels, hasToc, homeRel = 'Home.md', basePath, ownWikis }) {
  const strip = (r) => r.replace(/\.md$/i, '');
  const exact = new Map();
  const lower = new Map();
  const byBase = new Map(); // basename (lowercase) -> pages
  for (const p of pages) {
    const k = strip(p.rel);
    exact.set(k, p);
    lower.set(k.toLowerCase(), p);
    const b = k.split('/').pop().toLowerCase();
    byBase.set(b, [...(byBase.get(b) ?? []), p]);
  }
  const excludedKeys = new Set();
  for (const r of excludedRels) {
    excludedKeys.add(strip(r).toLowerCase());
    excludedKeys.add(strip(r).split('/').pop().toLowerCase());
  }
  const own = new Set(ownWikis.map((w) => w.toLowerCase()));
  const homeKey = strip(homeRel).toLowerCase();
  // Number of GitHub wiki links left external because their owner/repo is not in ownWikis.
  const stats = { externalWikiLinks: 0 };

  const pageUrl = (page) => `${basePath}${encodePath(page.slug)}/`;
  const frag = (f) => (f ? '#' + encodeURIComponent(safeDecode(f)) : '');

  /** @returns {{status:'ok', href:string}|{status:'excluded'}|{status:'missing'}} */
  function byName(name) {
    const key = safeDecode(name).replace(/\.md$/i, '');
    const lk = key.toLowerCase();
    if (hasToc && lk === homeKey) return { status: 'ok', href: `${basePath}toc/` };
    const hit = exact.get(key) ?? lower.get(lk) ?? (byBase.get(lk)?.length === 1 ? byBase.get(lk)[0] : undefined);
    if (hit) return { status: 'ok', href: pageUrl(hit) };
    if (excludedKeys.has(lk)) return { status: 'excluded' };
    return { status: 'missing' };
  }

  /**
   * Rewrites href. Returns {href} (or unchanged) and optionally {warn: category}.
   * @param {string} href
   * @param {string} fromRel path of the current file (for relative links)
   */
  function rewrite(href, fromRel) {
    const m = WIKI_URL.exec(href);
    if (m) {
      const [, owner, repo, page, anchor] = m;
      if (!own.has(`${owner}/${repo}`.toLowerCase())) {
        stats.externalWikiLinks += 1;
        return { href };
      }
      if (!page) return { href: basePath + frag(anchor) };
      const r = byName(page);
      if (r.status === 'ok') return { href: r.href + frag(anchor) };
      return { href, warn: r.status === 'excluded' ? 'link-to-excluded' : 'broken-wiki-link' };
    }
    if (href.startsWith('#') || href.startsWith('/') || HAS_SCHEME.test(href) || href.startsWith('//')) return { href };
    const hashAt = href.indexOf('#');
    const rawPath = (hashAt === -1 ? href : href.slice(0, hashAt)).replace(/\?.*$/, '');
    const anchor = hashAt === -1 ? '' : href.slice(hashAt + 1);
    const decoded = safeDecode(rawPath);
    if (!/\.md$/i.test(decoded)) return { href };
    const target = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), decoded));
    if (target.startsWith('../')) return { href, warn: 'broken-wiki-link' };
    const r = byName(target);
    if (r.status === 'ok') return { href: r.href + frag(anchor) };
    return { href, warn: r.status === 'excluded' ? 'link-to-excluded' : 'broken-wiki-link' };
  }

  return { rewrite, pageUrl, stats };
}

/** markdown-it plugin: rewrites links at render time (sources are not modified) and catches blob: images. */
export function linksPlugin(md, getResolver) {
  md.core.ruler.after('linkify', 'site_links', (state) => {
    const { warn, file } = state.env;
    const resolver = getResolver();
    for (const blk of state.tokens) {
      if (blk.type !== 'inline' || !blk.children) continue;
      const line = (blk.map?.[0] ?? 0) + 1;
      for (const t of blk.children) {
        if (t.type === 'link_open') {
          const href = t.attrGet('href');
          if (!href) continue;
          const res = resolver.rewrite(href, file);
          if (res.href !== href) t.attrSet('href', res.href);
          if (res.warn) warn?.(res.warn, line, href);
        } else if (t.type === 'image') {
          const src = t.attrGet('src') ?? '';
          if (/^blob:/i.test(src)) warn?.('unloadable-image', line, src);
        }
      }
    }
  });
}
