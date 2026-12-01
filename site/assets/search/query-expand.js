// Search query expansion: synonyms, transliteration, keyboard layout, nearest dictionary terms. Pure logic.
import { fixLayout, latToRu, ruToLatVariants } from './translit.js';

export const MAX_VARIANTS = 6;

/** lowercase, yo -> e (Cyrillic), trim, collapse of whitespace. */
export const normalizeQuery = (q) => String(q ?? '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();

/** Levenshtein distance with a cutoff: returns max+1 if it is greater than max. */
export function levenshtein(a, b, max = 2) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j += 1) {
      const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** Synonym indexes: value -> canonical, canonical -> values. */
export function indexSynonyms(synonyms = {}) {
  const toCanon = new Map();
  const toValues = new Map();
  for (const [canonRaw, values] of Object.entries(synonyms)) {
    const canon = normalizeQuery(canonRaw);
    const vals = (values ?? []).map(normalizeQuery).filter(Boolean);
    toValues.set(canon, vals);
    for (const v of vals) if (!toCanon.has(v)) toCanon.set(v, canon);
  }
  return { toCanon, toValues };
}

const maxDistance = (len) => (len >= 8 ? 2 : len >= 5 ? 1 : 0);

/** Nearest dictionary terms (dictionary order = decreasing importance). */
export function nearestTerms(word, vocabList, limit = 2) {
  const max = maxDistance(word.length);
  if (!max) return [];
  const found = [];
  for (let i = 0; i < vocabList.length; i += 1) {
    const t = vocabList[i];
    if (t === word) continue;
    const d = levenshtein(word, t, max);
    if (d <= max) found.push({ t, d, i });
  }
  found.sort((x, y) => x.d - y.d || x.i - y.i);
  return found.slice(0, limit).map((x) => x.t);
}

/** Alternative class for ordering: 0 is a dictionary term, 1 is Latin, 2 is Cyrillic (noisy in Pagefind because of prefixes). */
const altClass = (v, vocabSet) => (vocabSet.has(v) ? 0 : /^[a-z0-9+#._-]+$/.test(v) ? 1 : 2);

/** Alternatives of one word in decreasing priority (excluding the word itself). */
function tokenAlternatives(token, ctx) {
  const { vocabSet, vocabList, syn } = ctx;
  const alts = [];
  const exact = new Set(); // exact matches: synonyms and transliteration/layout found in the dictionary
  const add = (v, isExact = false) => { if (v && v !== token && !alts.includes(v)) alts.push(v); if (isExact && v && v !== token) exact.add(v); };

  // 1. synonyms: word is a variant -> canonical and its siblings; word is canonical -> variants
  const canon = syn.toCanon.get(token);
  if (canon) { add(canon, true); for (const v of syn.toValues.get(canon) ?? []) add(v, true); }
  for (const v of syn.toValues.get(token) ?? []) add(v, true);

  const isCyr = /[а-я]/.test(token);
  const isLat = /^[a-z0-9+#._-]+$/.test(token);
  if (isCyr) {
    // 2. transliteration and layout: first the variants present in the dictionary
    const lat = ruToLatVariants(token);
    for (const v of lat) if (vocabSet.has(v)) add(v, true);
    const lay = fixLayout(token);
    if (lay && vocabSet.has(lay)) add(lay, true);
    // 3. nearest dictionary terms
    // (only if there is no exact synonym/transliteration: otherwise noise like string remains for the Cyrillic spelling of spring)
    if (!alts.length) for (const v of lat) for (const n of nearestTerms(v, vocabList, 1)) add(n);
    // 4. no dictionary: the main transliteration as a last resort
    if (!vocabSet.size && lat.length) add(lat[0]);
  } else if (isLat) {
    const lay = fixLayout(token); // gjcnuhtc -> Cyrillic postgres -> postgres
    if (lay && /[а-я]/.test(lay)) for (const v of ruToLatVariants(lay)) if (vocabSet.has(v)) add(v, true);
    if (!vocabSet.has(token) && !alts.length) for (const n of nearestTerms(token, vocabList, 2)) add(n);
    if (vocabSet.has(token)) add(latToRu(token));
  }
  // stable sort by class: dictionary terms, Latin, Cyrillic
  const sorted = alts
    .map((v, i) => ({ v, i, c: altClass(v, vocabSet) }))
    .sort((x, y) => x.c - y.c || x.i - y.i);
  // A Russian word that matched a Latin dictionary term (Cyrillic postgres -> postgres): the other Russian
  // variants are colloquial spellings of the same term, and Pagefind finds noise for them via prefixes.
  const dropCyr = isCyr && sorted.some((x) => x.c === 0);
  const res = sorted.filter((x) => !(dropCyr && x.c === 2)).map((x) => x.v);
  res.exact = exact;
  return res;
}

/** Splitting into units: multi-word synonym keys/values (e.g. Cyrillic spring boot) are glued before tokenization, greedily (up to 3 words). */
function splitUnits(text, syn) {
  const words = text.split(' ');
  const known = (p) => syn.toCanon.has(p) || syn.toValues.has(p);
  const out = [];
  for (let i = 0; i < words.length;) {
    let n = Math.min(3, words.length - i);
    while (n > 1 && !known(words.slice(i, i + n).join(' '))) n -= 1;
    out.push(words.slice(i, i + n).join(' '));
    i += n;
  }
  return out;
}

/**
 * Query variants (up to limit, deterministic order): the original, replacements by alternative rank,
 * voice recognition hypotheses (extra) and their expansions.
 * @param {string} query
 * @param {{vocab?:string[], synonyms?:Record<string,string[]>, extra?:string[], limit?:number}} [opts]
 * @returns {string[]}
 */
export function expandQuery(query, opts = {}) {
  return expandQueryDetailed(query, opts).map((v) => v.q);
}

/** Same, but the items are {q, exact}: exact means the variant consists entirely of exact synonyms/transliterations from the dictionary (weight 1.0 in RRF). */
export function expandQueryDetailed(query, { vocab = [], synonyms = {}, extra = [], limit = MAX_VARIANTS } = {}) {
  const orig = normalizeQuery(query);
  if (!orig) return [];
  const ctx = { vocabList: vocab, vocabSet: new Set(vocab), syn: indexSynonyms(synonyms) };
  const cache = new Map();
  const alts = (t) => {
    if (!cache.has(t)) cache.set(t, tokenAlternatives(t, ctx));
    return cache.get(t);
  };
  // Variant of rank r: each word is replaced by its r-th alternative (or the first one if there are fewer).
  const byRank = (text, r) => {
    const tokens = splitUnits(text, ctx.syn);
    let changed = 0;
    let allExact = true;
    const words = tokens.map((t) => {
      const a = alts(t);
      if (!a.length) return t;
      const pick = a[r] ?? a[0];
      changed += 1;
      if (!a.exact.has(pick)) allExact = false;
      return pick;
    });
    // "spring boot" must not turn into a doubled Cyrillic "boot": consecutive identical words are collapsed
    const q = words.join(' ').split(' ').filter((w, i, arr) => i === 0 || w !== arr[i - 1]).join(' ');
    return { q, exact: changed > 0 && allExact };
  };
  const plain = (q) => (q ? { q, exact: false } : null);
  const extras = [...new Set(extra.map(normalizeQuery).filter((e) => e && e !== orig))];
  const candidates = [
    plain(orig),
    byRank(orig, 0),
    plain(extras[0]),
    byRank(orig, 1),
    plain(extras[1]),
    byRank(orig, 2),
    ...extras.map((e) => byRank(e, 0)),
    byRank(orig, 3),
    byRank(orig, 4),
  ];
  const out = [];
  for (const c of candidates) if (c && c.q && !out.some((o) => o.q === c.q)) out.push(c);
  return out.slice(0, limit);
}
