// Section texts for client-side RAG. Main path: same-origin fetch of the page + HTML parsing by headings;
// fallback: a slice of the Pagefind content by locations, then plain_excerpt/excerpt.
import { excerptToSegments, fetchUrl } from '../search/search-core.js';

export const MAX_SECTION_CHARS = 3000;

/** Truncation at a paragraph boundary with an "…" mark. */
export function truncateText(text, max = MAX_SECTION_CHARS) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const para = cut.lastIndexOf('\n\n');
  const base = para > max * 0.5 ? cut.slice(0, para) : cut.replace(/\s+\S*$/, '');
  return `${base.trimEnd()}\n…`;
}

/**
 * A section from a flat list of blocks [{level?, id?, text}] (level 1-6 is a heading): from the heading with anchorId
 * to the next heading of the same or a higher level. null: the anchor was not found.
 */
export function sliceSection(nodes, anchorId, max = MAX_SECTION_CHARS) {
  const start = nodes.findIndex((n) => n.level && n.id === anchorId);
  if (start === -1) return null;
  const level = nodes[start].level;
  const parts = [];
  for (let i = start + 1; i < nodes.length; i += 1) {
    if (nodes[i].level && nodes[i].level <= level) break;
    if (nodes[i].text) parts.push(nodes[i].text);
  }
  return { title: nodes[start].text, text: truncateText(parts.join('\n\n').trim(), max) };
}

/** DOM (DOMParser document) -> flat list of blocks. Copy buttons/anchors/scripts/styles are excluded. */
export function domToNodes(doc) {
  const root = doc.querySelector('article.md') ?? doc.querySelector('main') ?? doc.body;
  const nodes = [];
  for (const el of root.children) {
    const tag = el.tagName.toLowerCase();
    if (tag === 'script' || tag === 'style') continue;
    const clone = el.cloneNode(true);
    for (const junk of clone.querySelectorAll('script, style, .copy-btn, .header-anchor')) junk.remove();
    const text = (clone.textContent ?? '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    const m = /^h([1-6])$/.exec(tag);
    nodes.push(m ? { level: Number(m[1]), id: el.id, text } : { tag, text });
  }
  return nodes;
}

/** A slice of the page content by word numbers (locations): from the anchor to the next heading of the same/higher level. */
export function sliceByLocations(content, anchor, anchors = [], max = MAX_SECTION_CHARS) {
  if (!content || typeof anchor?.location !== 'number') return null;
  const level = Number(/^h([1-6])$/.exec(anchor.element ?? '')?.[1] ?? 6);
  const next = anchors
    .filter((a) => typeof a.location === 'number' && a.location > anchor.location && Number(/^h([1-6])$/.exec(a.element ?? '')?.[1] ?? 7) <= level)
    .sort((a, b) => a.location - b.location)[0];
  const words = content.split(/\s+/);
  const text = words.slice(anchor.location, next ? next.location : undefined).join(' ').trim();
  return text ? truncateText(text, max) : null;
}

const anchorIdOf = (sub) => sub?.anchor?.id ?? (sub?.url?.includes('#') ? safeDecode(sub.url.slice(sub.url.indexOf('#') + 1)) : null);
function safeDecode(s) { try { return decodeURIComponent(s); } catch { return s; } }

/** Section descriptors from the results: sub_results with an anchor in page order; a page without them is taken whole. Up to n items. */
export function selectSections(pages, n = 5) {
  const out = [];
  for (const page of pages) {
    const subs = (page.subResults ?? []).filter((s) => anchorIdOf(s));
    const pageTitle = page.data?.meta?.title || page.data?.url || '';
    if (subs.length) {
      for (const sub of subs) {
        out.push({ pageTitle, sectionTitle: sub.title || sub.anchor?.text || '', url: sub.url, anchorId: anchorIdOf(sub), page, sub });
      }
    } else {
      out.push({ pageTitle, sectionTitle: '', url: page.data?.url ?? '', anchorId: null, page, sub: null });
    }
    if (out.length >= n) break;
  }
  return out.slice(0, n);
}

const excerptText = (html) => excerptToSegments(html).map((s) => s.text).join('').trim();

/**
 * Text of one section. Order: fetch+DOM -> content slice by locations -> page content -> plain_excerpt -> excerpt.
 * @param {object} desc descriptor from selectSections
 * @param {{fetchImpl?:Function, parseHtml?:(html:string)=>object[], max?:number}} deps parseHtml: html -> nodes
 * @returns {Promise<{text:string, source:string}|null>}
 */
export async function loadSectionText(desc, { fetchImpl, parseHtml, max = MAX_SECTION_CHARS } = {}) {
  const data = desc.page?.data ?? {};
  if (fetchImpl && parseHtml && desc.anchorId) {
    try {
      const res = await fetchImpl(fetchUrl(desc.url), { credentials: 'same-origin' });
      if (res.ok) {
        const sec = sliceSection(parseHtml(await res.text()), desc.anchorId, max);
        if (sec?.text) return { text: sec.text, source: 'dom' };
      }
    } catch { /* fallback below */ }
  }
  const content = data.content ?? data.raw_content;
  if (desc.sub?.anchor) {
    const cut = sliceByLocations(content, desc.sub.anchor, data.anchors ?? [], max);
    if (cut) return { text: cut, source: 'content-slice' };
  }
  if (!desc.anchorId && content) return { text: truncateText(String(content).trim(), max), source: 'content' };
  const plain = desc.sub?.plain_excerpt ?? data.plain_excerpt;
  if (plain) return { text: truncateText(excerptText(plain) || String(plain), max), source: 'plain_excerpt' };
  const ex = excerptText(desc.sub?.excerpt ?? data.excerpt);
  return ex ? { text: truncateText(ex, max), source: 'excerpt' } : null;
}

/** Texts of all sections (in parallel); sections without text are skipped. */
export async function loadSections(descs, deps) {
  const loaded = await Promise.all(descs.map(async (d) => ({ d, r: await loadSectionText(d, deps).catch(() => null) })));
  return loaded
    .filter((x) => x.r && x.r.text)
    .map(({ d, r }) => ({ pageTitle: d.pageTitle, sectionTitle: d.sectionTitle, url: d.url, text: r.text, source: r.source }));
}
