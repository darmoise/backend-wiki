// Latin-term vocabulary and synonyms for search query expansion (client: assets/vocab.json, assets/synonyms.json).
import fs from 'node:fs/promises';

/** Maximum size of vocab.json in bytes (terms only, no page text). */
export const VOCAB_MAX_BYTES = 100 * 1024;
const MIN_FREQ = 2;
const HEAD_WEIGHT = 3;
const STOP = new Set(
  ('the and for with that this from are not you your can will have has was were its our but all any may use used using ' +
    'when what which then than into out one new get set').split(' '),
);

const WORD = /[A-Za-z][A-Za-z0-9_]{2,39}/g;

function stripNoise(src) {
  return src
    .replace(/\]\([^)\s]*(?:\s+"[^"]*")?\)/g, ']') // link targets
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/<[^>]*>/g, ' ');
}

function count(map, text, weight) {
  for (const m of text.matchAll(WORD)) {
    const w = m[0].toLowerCase();
    if (STOP.has(w)) continue;
    const e = map.get(w) ?? { freq: 0, score: 0 };
    e.freq += 1;
    e.score += weight;
    map.set(w, e);
  }
}

/**
 * Builds the vocabulary from the sources of PUBLISHED pages (excluded ones are not passed here).
 * @param {{source:string, title?:string, headings?:{title:string}[]}[]} pages
 * @returns {string[]} terms by descending importance, within VOCAB_MAX_BYTES
 */
export function buildVocab(pages, maxBytes = VOCAB_MAX_BYTES) {
  const map = new Map();
  for (const p of pages) {
    count(map, stripNoise(p.source ?? ''), 1);
    // inline code and headings: increased weight
    for (const m of (p.source ?? '').matchAll(/`([^`\n]{2,80})`/g)) count(map, m[1], HEAD_WEIGHT);
    for (const h of p.headings ?? []) count(map, h.title ?? '', HEAD_WEIGHT);
    if (p.title) count(map, p.title, HEAD_WEIGHT);
  }
  const terms = [...map.entries()]
    .filter(([, e]) => e.freq >= MIN_FREQ)
    .sort((a, b) => b[1].score - a[1].score || (a[0] < b[0] ? -1 : 1))
    .map(([w]) => w);
  const out = [];
  let size = 24; // JSON service brackets
  for (const t of terms) {
    size += t.length + 3;
    if (size > maxBytes) break;
    out.push(t);
  }
  return out;
}

/** Format check of synonyms.json: { "canonical": ["variant", ...] } */
export function validateSynonyms(data, where = 'synonyms.json') {
  const fail = (msg) => {
    throw new Error(`${where}: ${msg}. Expected format { "postgres": ["постгрес", "pg"], ... }`);
  };
  if (data === null || typeof data !== 'object' || Array.isArray(data)) fail('the root must be an object');
  for (const [key, values] of Object.entries(data)) {
    if (!key.trim()) fail('empty key');
    if (!Array.isArray(values)) fail(`the value of key "${key}" must be an array of strings`);
    for (const v of values) {
      if (typeof v !== 'string' || !v.trim()) fail(`"${key}" contains an empty or non-string value`);
    }
  }
  return data;
}

export async function loadSynonyms(file) {
  let text;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (err) {
    throw new Error(`could not read ${file}: ${err.message}`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`${file}: invalid JSON (${err.message})`);
  }
  return validateSynonyms(data, file);
}
