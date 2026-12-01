// Safe rendering of the model's answer. Model text never reaches innerHTML: markdown -> AST -> createElement/textContent.
// Links are only of the form [n] pointing at the number of a provided source; href comes from the sources array, not from the model text.

const MAX_DEPTH = 3;

/** Parses inline markup. @returns {object[]} nodes {t:'text'|'strong'|'em'|'code'|'cite'|'br'} */
export function parseInline(src, sourceCount = 0, depth = 0) {
  const out = [];
  let text = '';
  const flush = () => { if (text) { out.push({ t: 'text', text }); text = ''; } };
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '`') {
      const end = src.indexOf('`', i + 1);
      if (end > i + 1) { flush(); out.push({ t: 'code', text: src.slice(i + 1, end) }); i = end + 1; continue; }
    } else if (ch === '*' && src[i + 1] === '*' && depth < MAX_DEPTH) {
      const end = src.indexOf('**', i + 2);
      if (end > i + 2) { flush(); out.push({ t: 'strong', children: parseInline(src.slice(i + 2, end), sourceCount, depth + 1) }); i = end + 2; continue; }
    } else if (ch === '*' && depth < MAX_DEPTH && src[i + 1] !== ' ' && src[i + 1] !== '*') {
      const end = src.indexOf('*', i + 1);
      if (end > i + 1 && src[end - 1] !== ' ') { flush(); out.push({ t: 'em', children: parseInline(src.slice(i + 1, end), sourceCount, depth + 1) }); i = end + 1; continue; }
    } else if (ch === '[') {
      const m = /^\[(\d{1,3})\]/.exec(src.slice(i, i + 6));
      // [n] is a source link only if the source exists and no "(url)" follows (a regular markdown link stays text)
      if (m && Number(m[1]) >= 1 && Number(m[1]) <= sourceCount && src[i + m[0].length] !== '(') {
        flush();
        out.push({ t: 'cite', n: Number(m[1]) });
        i += m[0].length;
        continue;
      }
    }
    text += ch;
    i += 1;
  }
  flush();
  return out;
}

/** Blocks: p, code, ul, ol. Headings # -> bold paragraph. An unclosed ``` is code up to the end of the text. */
export function parseMarkdown(src, sourceCount = 0) {
  const lines = String(src ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let para = [];
  let list = null;
  const flushPara = () => {
    if (!para.length) return;
    const inlines = [];
    para.forEach((l, idx) => { if (idx) inlines.push({ t: 'br' }); inlines.push(...parseInline(l, sourceCount)); });
    blocks.push({ type: 'p', inlines });
    para = [];
  };
  const flushList = () => { if (list) { blocks.push(list); list = null; } };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fence = /^\s*```(.*)$/.exec(line);
    if (fence) {
      flushPara(); flushList();
      const code = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { code.push(lines[i]); i += 1; }
      blocks.push({ type: 'code', text: code.join('\n') });
      continue;
    }
    if (!line.trim()) { flushPara(); flushList(); continue; }
    const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line);
    if (heading) {
      flushPara(); flushList();
      blocks.push({ type: 'p', inlines: [{ t: 'strong', children: parseInline(heading[1], sourceCount, 1) }] });
      continue;
    }
    const ul = /^\s*[-*]\s+(.*)$/.exec(line);
    const ol = /^\s*\d{1,3}[.)]\s+(.*)$/.exec(line);
    if (ul || ol) {
      flushPara();
      const type = ul ? 'ul' : 'ol';
      if (!list || list.type !== type) { flushList(); list = { type, items: [] }; }
      list.items.push(parseInline((ul ?? ol)[1], sourceCount));
      continue;
    }
    flushList();
    para.push(line);
  }
  flushPara(); flushList();
  return blocks;
}

/** href is acceptable: a path of our site (starts with base, not //, no scheme). */
export function isSafeHref(url, base = '/') {
  if (typeof url !== 'string' || !url.startsWith(base) || url.startsWith('//')) return false;
  return !/^[a-z][a-z0-9+.-]*:/i.test(url) && !/[\u0000-\u001f\s]/.test(url);
}

/**
 * AST -> DOM. sources: [{url, title}] (index = n-1).
 * @param {Document} doc @param {object[]} blocks @param {{url:string,title?:string}[]} sources @param {string} base
 */
export function renderBlocks(doc, blocks, sources = [], base = '/') {
  const frag = doc.createDocumentFragment();
  const renderInline = (nodes, parent) => {
    for (const n of nodes) {
      if (n.t === 'text') parent.append(doc.createTextNode(n.text));
      else if (n.t === 'br') parent.append(doc.createElement('br'));
      else if (n.t === 'code') { const e = doc.createElement('code'); e.textContent = n.text; parent.append(e); }
      else if (n.t === 'strong' || n.t === 'em') { const e = doc.createElement(n.t); renderInline(n.children, e); parent.append(e); }
      else if (n.t === 'cite') {
        const src = sources[n.n - 1];
        if (src && isSafeHref(src.url, base)) {
          const a = doc.createElement('a');
          a.setAttribute('href', src.url);
          a.className = 'bw-cite';
          a.textContent = `[${n.n}]`;
          if (src.title) a.setAttribute('title', src.title);
          parent.append(a);
        } else {
          parent.append(doc.createTextNode(`[${n.n}]`));
        }
      }
    }
  };
  for (const b of blocks) {
    if (b.type === 'p') { const p = doc.createElement('p'); renderInline(b.inlines, p); frag.append(p); }
    else if (b.type === 'code') {
      const pre = doc.createElement('pre');
      const code = doc.createElement('code');
      code.textContent = b.text;
      pre.append(code);
      frag.append(pre);
    } else {
      const list = doc.createElement(b.type);
      for (const item of b.items) { const li = doc.createElement('li'); renderInline(item, li); list.append(li); }
      frag.append(list);
    }
  }
  return frag;
}

/** Redraws the container with the model's answer. */
export function renderAnswer(doc, container, text, sources, base) {
  container.replaceChildren(renderBlocks(doc, parseMarkdown(text, sources.length), sources, base));
}
