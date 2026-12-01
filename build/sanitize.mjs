// Sanitizer for raw HTML from markdown (html_block / html_inline tokens). Allowlist-based:
// the output is rebuilt from parsed and normalized values; the source string is never copied.
// Anything not parsed as a fully valid allowed tag is escaped or removed.
import { ALLOWED_TAGS, escapeHtml, tagName } from './html-escape.mjs';

/** ids reserved by the template/scripts (DOM clobbering protection), plus any id with the bw- prefix. */
export const RESERVED_IDS = new Set([
  'search', 'sidebar', 'menu-toggle', 'theme-toggle', 'content', 'layout', 'main',
  'pagefind', 'pagefindui', 'pagefindhighlight', 'speechrecognition', 'webkitspeechrecognition',
]);
export const RESERVED_ID_PREFIX = 'bw-';

const GLOBAL_ATTRS = new Set(['id', 'class', 'title', 'lang']);
const TAG_ATTRS = {
  a: new Set(['href']),
  img: new Set(['src', 'alt', 'width', 'height', 'loading']),
  td: new Set(['colspan', 'rowspan', 'align']),
  th: new Set(['colspan', 'rowspan', 'align']),
  ol: new Set(['start']),
  details: new Set(['open']),
};
const BOOLEAN_ATTRS = new Set(['open']);

const NAMED = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", colon: ':', tab: '\t', newline: '\n', nbsp: String.fromCodePoint(0xa0),
  lpar: '(', rpar: ')', sol: '/', bsol: '\\', period: '.', comma: ',', semi: ';', equals: '=', num: '#',
  excl: '!', quest: '?', lsqb: '[', rsqb: ']', lbrack: '[', rbrack: ']', lcub: '{', rcub: '}', percnt: '%',
};

/** Decodes numeric and the main named entities (enough for scheme checks). */
export function decodeEntities(s) {
  return s.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([A-Za-z][A-Za-z0-9]*));?/g, (m, dec, hex, name) => {
    if (name) {
      const v = NAMED[name.toLowerCase()];
      return v === undefined ? m : v;
    }
    const cp = dec !== undefined ? Number(dec) : parseInt(hex, 16);
    if (!Number.isFinite(cp) || cp === 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return String.fromCodePoint(0xfffd);
    return String.fromCodePoint(cp);
  });
}

// Control, whitespace and "invisible" characters that a browser or a person may insert inside a scheme.
// Code ranges (as numbers, so the source has no invisible characters).
const INVISIBLE_RANGES = [[0, 0x20], [0x7f, 0x9f], [0xad, 0xad], [0x1680, 0x1680], [0x180e, 0x180e], [0x2000, 0x200f], [0x2028, 0x202f], [0x205f, 0x2064], [0x3000, 0x3000], [0xfeff, 0xfeff]];
const INVISIBLE_SET = (cp) => INVISIBLE_RANGES.some(([a, b]) => cp >= a && cp <= b);
const stripInvisible = (str) => [...str].filter((ch) => !INVISIBLE_SET(ch.codePointAt(0))).join('');

/** URL check: returns the normalized value or null (forbidden). */
export function checkUrl(decoded, { schemes, allowDataImage = false }) {
  const probe = stripInvisible(decoded).toLowerCase();
  const m = /^([a-z][a-z0-9+.-]*):/.exec(probe);
  if (m) {
    const scheme = m[1];
    if (scheme === 'data') {
      if (allowDataImage && /^data:image\/(png|gif|jpeg|webp)[;,]/.test(probe)) return decoded.replace(/[\t\n\r]/g, '').trim();
      return null;
    }
    if (!schemes.includes(scheme)) return null;
  }
  return decoded.replace(/[\t\n\r]/g, '').trim();
}

const isExternal = (url) => /^(?:https?:)?\/\//i.test(url);

/** Check/normalize a single attribute. Returns the value string, '' for boolean, or null (drop). */
function checkAttr(tag, name, rawValue) {
  const value = rawValue === null ? '' : decodeEntities(rawValue);
  switch (name) {
    case 'id': {
      const v = value.trim();
      if (!/^[^\s"'<>&=`]{1,100}$/.test(v)) return null;
      if (RESERVED_IDS.has(v.toLowerCase()) || v.toLowerCase().startsWith(RESERVED_ID_PREFIX)) return null;
      return v;
    }
    case 'class':
      return /^[\w -]*$/.test(value) ? value.trim() : null;
    case 'title':
    case 'alt':
      return value;
    case 'lang':
      return /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8})*$/.test(value.trim()) ? value.trim() : null;
    case 'href':
      return checkUrl(value, { schemes: ['http', 'https', 'mailto'] });
    case 'src':
      return checkUrl(value, { schemes: ['https'], allowDataImage: true });
    case 'width':
    case 'height':
      return /^\d{1,5}(%|px)?$/.test(value.trim()) ? value.trim() : null;
    case 'loading':
      return /^(lazy|eager)$/i.test(value.trim()) ? value.trim().toLowerCase() : null;
    case 'colspan':
    case 'rowspan':
    case 'start':
      return /^\d{1,4}$/.test(value.trim()) ? value.trim() : null;
    case 'align':
      return /^(left|center|right|justify)$/i.test(value.trim()) ? value.trim().toLowerCase() : null;
    case 'open':
      return '';
    default:
      return null;
  }
}

const NAME_START = /[A-Za-z]/;
const ATTR_NAME = /^[A-Za-z_:][\w:.-]*$/;

/**
 * Parses a tag at position i (s[i] === '<'). Separators: whitespace and '/'.
 * @returns {{end:number, closing:boolean, name:string, attrs:{name:string,value:string|null}[]}|null} null — not a valid tag.
 */
export function parseTag(s, start) {
  let i = start + 1;
  let closing = false;
  if (s[i] === '/') { closing = true; i += 1; }
  if (!NAME_START.test(s[i] ?? '')) return null;
  const nameStart = i;
  while (i < s.length && /[A-Za-z0-9-]/.test(s[i])) i += 1;
  const name = s.slice(nameStart, i).toLowerCase();
  if (i < s.length && !/[\s/>]/.test(s[i])) return null;
  const attrs = [];
  for (;;) {
    while (i < s.length && /[\s/]/.test(s[i])) i += 1;
    if (i >= s.length) return null;
    if (s[i] === '>') return { end: i + 1, closing, name, attrs };
    const aStart = i;
    while (i < s.length && !/[\s/>=<"'`]/.test(s[i])) i += 1;
    const aName = s.slice(aStart, i);
    if (!ATTR_NAME.test(aName)) return null;
    let j = i;
    while (j < s.length && /\s/.test(s[j])) j += 1;
    let value = null;
    if (s[j] === '=') {
      j += 1;
      while (j < s.length && /\s/.test(s[j])) j += 1;
      const q = s[j];
      if (q === '"' || q === "'" || q === '`') {
        const close = s.indexOf(q, j + 1);
        if (close === -1) return null;
        value = s.slice(j + 1, close);
        j = close + 1;
      } else {
        const vStart = j;
        while (j < s.length && !/[\s>]/.test(s[j])) j += 1;
        value = s.slice(vStart, j);
        if (value === '' || /["'<`]/.test(value)) return null;
      }
      i = j;
    }
    attrs.push({ name: aName.toLowerCase(), value });
  }
}

const escAttr = (v) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Rebuilds the tag. Returns {html, dropped:string[]}. */
function buildTag(tag, onDrop) {
  if (tag.closing) return `</${tag.name}>`;
  const allowed = TAG_ATTRS[tag.name];
  const seen = new Set();
  const out = [];
  let href = null;
  for (const a of tag.attrs) {
    if (seen.has(a.name)) continue; // duplicates: the first one wins, as in browsers
    seen.add(a.name);
    if (!(GLOBAL_ATTRS.has(a.name) || allowed?.has(a.name))) { onDrop(a.name); continue; }
    const v = checkAttr(tag.name, a.name, a.value);
    if (v === null) { onDrop(a.name); continue; }
    if (a.name === 'href') href = v;
    out.push(BOOLEAN_ATTRS.has(a.name) ? a.name : `${a.name}="${escAttr(v)}"`);
  }
  if (tag.name === 'a' && href !== null && isExternal(href)) out.push('rel="noopener noreferrer"');
  return `<${tag.name}${out.length ? ' ' + out.join(' ') : ''}>`;
}

/**
 * Sanitizes a raw HTML fragment.
 * @param {string} raw
 * @param {(category:string, offset:number, message:string)=>void} [warn]
 * @returns {string}
 */
export function sanitizeHtml(raw, warn = () => {}) {
  let out = '';
  let i = 0;
  while (i < raw.length) {
    const lt = raw.indexOf('<', i);
    if (lt === -1) { out += raw.slice(i); break; }
    out += raw.slice(i, lt);
    // Comment, CDATA, PI, declarations: removed entirely (not shown as text).
    let skipTo = -1;
    if (raw.startsWith('<!--', lt)) {
      const e = raw.indexOf('-->', lt + 4);
      skipTo = e === -1 ? raw.length : e + 3;
    } else if (raw.startsWith('<![CDATA[', lt)) {
      const e = raw.indexOf(']]>', lt);
      skipTo = e === -1 ? raw.length : e + 3;
    } else if (raw.startsWith('<?', lt)) {
      const e = raw.indexOf('>', lt);
      skipTo = e === -1 ? raw.length : e + 1;
    } else if (raw.startsWith('<!', lt)) {
      const e = raw.indexOf('>', lt);
      skipTo = e === -1 ? raw.length : e + 1;
    }
    if (skipTo !== -1) { i = skipTo; continue; }

    const tag = parseTag(raw, lt);
    if (!tag) {
      if (/^<\/?[A-Za-z]/.test(raw.slice(lt, lt + 3))) warn('unsafe-html', lt, `invalid tag escaped: ${raw.slice(lt, lt + 40).split('\n')[0]}`);
      out += '&lt;';
      i = lt + 1;
      continue;
    }
    const text = raw.slice(lt, tag.end);
    if (!ALLOWED_TAGS.has(tag.name)) {
      warn('unknown-html-tag', lt, text);
      out += escapeHtml(text);
    } else {
      out += buildTag(tag, (attr) => warn('unsafe-html', lt, `attribute removed: <${tag.name} ${attr}>`));
    }
    i = tag.end;
  }
  return out;
}

function lineOf(content, offset) {
  let n = 0;
  for (let i = 0; i < offset; i += 1) if (content.charCodeAt(i) === 10) n += 1;
  return n;
}

/**
 * markdown-it plugin: sanitizer on html_block and html_inline tokens (core rule after linkify).
 * Other HTML (the generator's own attributes: data-pagefind-ignore, aria-hidden, hljs-*, table-wrap, align-*) is untouched.
 * An unknown inline tag gets the html_escaped type: it is not merged with text and does not end up in the heading id (as on GitHub).
 */
export function sanitizePlugin(md) {
  md.renderer.rules.html_escaped = (tokens, idx) => escapeHtml(tokens[idx].content);
  md.core.ruler.after('linkify', 'sanitize_html', (state) => {
    const warn = state.env.warn;
    for (const blk of state.tokens) {
      const baseLine = (blk.map?.[0] ?? 0) + 1;
      if (blk.type === 'html_block') {
        const original = blk.content;
        blk.content = sanitizeHtml(original, (cat, off, msg) => warn?.(cat, baseLine + lineOf(original, off), msg));
      } else if (blk.type === 'inline' && blk.children) {
        let line = baseLine;
        for (const t of blk.children) {
          if (t.type === 'softbreak' || t.type === 'hardbreak') line += 1;
          if (t.type !== 'html_inline') continue;
          const clean = sanitizeHtml(t.content, (cat, _off, msg) => warn?.(cat, line, msg));
          const name = tagName(t.content);
          if (name !== null && !ALLOWED_TAGS.has(name)) t.type = 'html_escaped';
          else t.content = clean;
        }
      }
    }
  });
}
