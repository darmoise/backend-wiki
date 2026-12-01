// Transliteration and keyboard layout. Pure functions, no DOM.

const lower = (s) => s.toLowerCase().replace(/ё/g, 'е');

// GOST 7.79, system B (Russian yo -> e: the query is normalized beforehand).
const GOST = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'j', к: 'k', л: 'l', м: 'm',
  н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'x', ц: 'c', ч: 'ch', ш: 'sh', щ: 'shh',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'ju', я: 'ja',
};
// "Colloquial" transcription, as English terms are spelled in Latin letters.
const COLLOQ = {
  ...GOST, й: 'y', х: 'h', ц: 'ts', щ: 'sch', ю: 'yu', я: 'ya', ы: 'y', э: 'e',
};
// Digraphs read differently in colloquial spelling: Cyrillic dzh -> j (dzhava -> java), ks -> x.
const COLLOQ_DIGRAPHS = { дж: 'j', кс: 'x' };

function mapRu(s, table, digraphs = {}) {
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    const two = s.slice(i, i + 2);
    if (digraphs[two] !== undefined) { out += digraphs[two]; i += 1; continue; }
    const ch = s[i];
    out += table[ch] ?? ch;
  }
  return out;
}

/** Collapses doubled letters: postgress -> postgres. */
const collapseDoubles = (s) => s.replace(/([a-z])\1+/g, '$1');

/**
 * Latin spellings of a Russian word (no duplicates, deterministic order):
 * colloquial, GOST 7.79-B, colloquial without doubled letters, colloquial with Cyrillic k -> c.
 */
export function ruToLatVariants(word) {
  const s = lower(word);
  if (!/[а-я]/.test(s)) return [];
  const colloq = mapRu(s, COLLOQ, COLLOQ_DIGRAPHS);
  const list = [colloq, mapRu(s, GOST), collapseDoubles(colloq), collapseDoubles(colloq).replace(/k(?=[aou])/g, 'c')];
  return [...new Set(list)];
}

export const ruToLat = (word) => ruToLatVariants(word)[0] ?? lower(word);

const LAT_DIGRAPHS = [
  ['shch', 'щ'], ['sch', 'щ'], ['sh', 'ш'], ['ch', 'ч'], ['zh', 'ж'], ['kh', 'х'], ['ts', 'ц'],
  ['yo', 'е'], ['yu', 'ю'], ['ya', 'я'], ['ye', 'е'], ['ck', 'к'], ['ph', 'ф'], ['ee', 'и'], ['oo', 'у'],
];
const LAT_SINGLE = {
  a: 'а', b: 'б', d: 'д', e: 'е', f: 'ф', g: 'г', h: 'х', i: 'и', j: 'дж', k: 'к', l: 'л', m: 'м', n: 'н',
  o: 'о', p: 'п', q: 'к', r: 'р', s: 'с', t: 'т', u: 'у', v: 'в', w: 'в', x: 'кс', y: 'и', z: 'з',
};

/** Latin -> Russian spelling (kafka, postgres and java get their Cyrillic spellings). */
export function latToRu(word) {
  const s = lower(word);
  if (!/[a-z]/.test(s)) return '';
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    const dg = LAT_DIGRAPHS.find(([k]) => s.startsWith(k, i));
    if (dg) { out += dg[1]; i += dg[0].length - 1; continue; }
    const ch = s[i];
    if (ch === 'c') { out += /[eiy]/.test(s[i + 1] ?? '') ? 'с' : 'к'; continue; }
    out += LAT_SINGLE[ch] ?? ch;
  }
  return out;
}

const RU_KEYS = 'йцукенгшщзхъфывапролджэячсмитьбю';
const EN_KEYS = "qwertyuiop[]asdfghjkl;'zxcvbnm,.";
const RU2EN = new Map([...RU_KEYS].map((c, i) => [c, EN_KEYS[i]]));
const EN2RU = new Map([...EN_KEYS].map((c, i) => [c, RU_KEYS[i]]));

/**
 * A word typed in the wrong keyboard layout: a Cyrillic string typed on the Latin keys -> postgres, and vice versa (gjcnuhtc -> Cyrillic postgres).
 * Returns '' if the word is mixed or the conversion makes no sense.
 */
export function fixLayout(word) {
  const s = lower(word);
  if (/^[а-я]+$/.test(s)) return [...s].map((c) => RU2EN.get(c) ?? c).join('');
  if (/^[a-z[\];',.]+$/.test(s) && /[a-z]/.test(s)) return [...s].map((c) => EN2RU.get(c) ?? c).join('');
  return '';
}
