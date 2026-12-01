// Search core: merging results over several query variants (RRF), excerpt parsing, links with highlighting.
// Pure logic, no DOM: pagefind is passed as a parameter.

export const RRF_K = 60;
export const WEIGHT_ORIGINAL = 1.0;
export const WEIGHT_VARIANT = 0.7;
export const TOP_PAGES = 10;
export const PER_VARIANT = 10;
export const MAX_SEARCH_CALLS = 14;
export const MIN_QUERY_LENGTH = 2;

/** Page key: URL without query and hash (with Cyrillic decoded when possible). */
export function pageKey(url) {
  const bare = String(url ?? '').replace(/[#?].*$/s, '');
  try { return decodeURI(bare); } catch { return bare; }
}

/**
 * Reciprocal Rank Fusion.
 * @param {{weight:number, items:{key:string, data:object}[]}[]} lists
 * @returns {{key:string, score:number, data:object, subResults:object[], matched:number[]}[]} by decreasing score, ties by order of appearance
 */
export function rrfMerge(lists, k = RRF_K) {
  const byKey = new Map();
  lists.forEach((list, li) => {
    if (!list) return;
    list.items.forEach((item, rank) => {
      let e = byKey.get(item.key);
      if (!e) {
        e = { key: item.key, score: 0, data: item.data, subResults: [], matched: [], order: byKey.size };
        byKey.set(item.key, e);
      }
      e.score += list.weight / (k + rank + 1);
      if (!e.matched.includes(li)) e.matched.push(li);
      for (const s of item.data?.sub_results ?? []) {
        if (s && !e.subResults.some((x) => x.url === s.url)) e.subResults.push(s);
      }
    });
  });
  return [...byKey.values()]
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .map(({ order, ...rest }) => rest);
}

/**
 * Search over query variants. An error in one variant does not break the others; if all fail, an exception is thrown.
 * @param {{search:(q:string)=>Promise<{results:{id?:string,data:()=>Promise<object>}[]}>}} pagefind
 * @param {string[]} variants the first is the original (weight 1.0), the rest 0.7
 */
export async function runSearch(pagefind, variants, { topPages = TOP_PAGES, perVariant = PER_VARIANT, maxCalls = MAX_SEARCH_CALLS } = {}) {
  // variants: strings or {q, exact}; exact (an exact synonym/transliteration from the dictionary) gets the original's weight
  const seen = new Set();
  const norm = variants.map((v) => (typeof v === 'string' ? { q: v, exact: false } : v)).filter((v) => v?.q?.trim() && !seen.has(v.q) && seen.add(v.q));
  const used = norm.slice(0, maxCalls);
  const dataCache = new Map();
  const loadData = (r) => {
    const id = r.id ?? r;
    if (!dataCache.has(id)) dataCache.set(id, r.data());
    return dataCache.get(id);
  };
  let failures = 0;
  const lists = await Promise.all(
    used.map(async ({ q: variant, exact }, i) => {
      try {
        const res = await pagefind.search(variant);
        const datas = await Promise.all(res.results.slice(0, perVariant).map(loadData));
        return { variant, weight: i === 0 || exact ? WEIGHT_ORIGINAL : WEIGHT_VARIANT, items: datas.map((d) => ({ key: pageKey(d.url), data: d })) };
      } catch {
        failures += 1;
        return null;
      }
    }),
  );
  if (used.length > 0 && failures === used.length) throw new Error('search-failed');
  return { variants: used.map((u) => u.q), pages: rrfMerge(lists).slice(0, topPages) };
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decodeText(s) {
  return s.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([a-zA-Z]+));/g, (m, dec, hex, name) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? m;
    const cp = dec !== undefined ? Number(dec) : parseInt(hex, 16);
    return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '';
  });
}

/**
 * Pagefind excerpt -> segments [{text, mark}]. Only text and <mark> are kept; any other tags are dropped
 * (only textContent and createElement('mark') then go to the DOM, innerHTML is not used).
 */
export function excerptToSegments(excerpt) {
  const segs = [];
  let mark = false;
  let pos = 0;
  const push = (raw) => {
    const text = decodeText(raw);
    if (text) segs.push({ text, mark });
  };
  for (const m of String(excerpt ?? '').matchAll(/<(\/?)([A-Za-z][A-Za-z0-9-]*)(?:\s[^>]*)?>/g)) {
    push(String(excerpt).slice(pos, m.index));
    pos = m.index + m[0].length;
    if (m[2].toLowerCase() === 'mark') mark = m[1] === '';
  }
  push(String(excerpt ?? '').slice(pos));
  return segs;
}

/** Sections to show: up to `max` sub_results that have an anchor. */
export function pickSections(subResults, max = 3) {
  return (subResults ?? []).filter((s) => s && typeof s.url === 'string' && s.url.includes('#')).slice(0, max);
}

/** Words to highlight on the target page: words of the original and of the variants, unique, up to 6. */
export function highlightTerms(variants, limit = 6) {
  const words = [];
  for (const v of variants) {
    for (const w of String(v).split(/\s+/)) {
      const t = w.trim();
      if (t.length >= 2 && !words.includes(t)) words.push(t);
    }
  }
  return words.slice(0, limit);
}

/** Link to a page/section: the query is replaced with ?highlight=..., the hash is preserved. */
export function buildLink(url, terms, { param = 'highlight' } = {}) {
  const raw = String(url ?? '');
  const hashAt = raw.indexOf('#');
  const hash = hashAt >= 0 ? raw.slice(hashAt) : '';
  const path = raw.replace(/[#?].*$/s, '');
  const q = terms.map((t) => `${param}=${encodeURIComponent(t)}`).join('&');
  return `${path}${q ? `?${q}` : ''}${hash}`;
}

/** URL for a same-origin fetch: without query and hash. */
export const fetchUrl = (url) => String(url ?? '').replace(/[#?].*$/s, '');
