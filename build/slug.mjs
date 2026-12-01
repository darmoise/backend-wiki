/** Page title: the only rule is the file name without .md (basename), -/_ -> space, trim. */
export function titleFromPath(relPath) {
  const base = relPath.split('/').pop().replace(/\.md$/i, '');
  return base.replace(/[-_]/g, ' ').trim() || base;
}

/** Page slug from a relative path: lowercase, everything except letters/digits and "/" -> "-". */
export function pageSlug(relPath) {
  const slug = relPath
    .replace(/\.md$/i, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}/]+/gu, '-')
    .replace(/-*\/-*/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/^[-/]+|[-/]+$/g, '');
  return slug || 'page';
}

/**
 * Assigns unique slugs. Collisions -> suffix -2, -3 (+ onCollision call).
 * @param {string[]} relPaths sorted paths
 * @param {string[]} reserved reserved slugs
 * @returns {Map<string,string>} relPath -> slug
 */
export function assignSlugs(relPaths, reserved = [], onCollision = () => {}) {
  const used = new Set(reserved);
  const reservedSet = new Set(reserved);
  const result = new Map();
  for (const rel of relPaths) {
    const base = pageSlug(rel);
    // The first segment must not match a dist service directory (assets/, pagefind/, toc/).
    const [first, ...rest] = base.split('/');
    const safeBase = reservedSet.has(first) ? [`${first}-2`, ...rest].join('/') : base;
    let slug = safeBase;
    let n = 1;
    while (used.has(slug)) {
      n += 1;
      slug = `${safeBase}-${n}`;
    }
    if (slug !== base) onCollision(rel, base, slug);
    used.add(slug);
    result.set(rel, slug);
  }
  return result;
}

/** Heading slug using the GitHub algorithm (deduplication -1, -2 is done by markdown-it-anchor). */
export function githubSlug(text) {
  const s = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}_\- ]/gu, '')
    .replace(/ /g, '-');
  return s || 'section';
}

/** URL path with percent-encoding (Cyrillic etc.). */
export function encodePath(p) {
  return encodeURI(p);
}
