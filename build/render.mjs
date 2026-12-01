import MarkdownIt from 'markdown-it';
import anchor from 'markdown-it-anchor';
import hljs from 'highlight.js';
import { githubSlug } from './slug.mjs';
import { escapeHtml } from './html-escape.mjs';
import { sanitizePlugin } from './sanitize.mjs';
import { linksPlugin } from './links.mjs';

function highlight(code, lang) {
  const name = (lang || '').trim().split(/\s+/)[0];
  const cls = name ? ` language-${escapeHtml(name)}` : '';
  let body = escapeHtml(code);
  if (name && hljs.getLanguage(name)) {
    try {
      body = hljs.highlight(code, { language: name, ignoreIllegals: true }).value;
    } catch {
      /* keep the escaped text */
    }
  }
  return `<pre class="hljs"><code class="hljs${cls}">${body}</code></pre>`;
}

/**
 * Creates the renderer. html:true, but raw HTML (html_block/html_inline) goes through a tag and attribute allowlist (sanitize.mjs).
 * @param {{ getResolver: () => object }} opts
 */
export function createRenderer({ getResolver }) {
  const state = { headings: [] };
  const md = new MarkdownIt({ html: true, linkify: true, typographer: false, highlight });

  md.use(anchor, {
    slugify: githubSlug,
    tabIndex: false,
    callback: (token, info) => {
      state.headings.push({ level: Number(token.tag.slice(1)), id: token.attrGet('id'), title: info.title });
    },
    permalink: anchor.permalink.linkInsideHeader({
      symbol: '#',
      placement: 'after',
      class: 'header-anchor',
      ariaHidden: true,
      renderAttrs: () => ({ 'data-pagefind-ignore': 'all' }),
    }),
  });
  md.use(sanitizePlugin);
  md.use(linksPlugin, getResolver);

  // Tables in a scrollable wrapper.
  md.renderer.rules.table_open = () => '<div class="table-wrap"><table>\n';
  md.renderer.rules.table_close = () => '</table></div>\n';

  // Column alignment: instead of style="text-align:..." (breaks CSP style-src 'self') we set an align-* class.
  for (const rule of ['th_open', 'td_open']) {
    md.renderer.rules[rule] = (tokens, idx, options, _env, self) => {
      const tok = tokens[idx];
      const style = tok.attrGet('style');
      if (style !== null) {
        tok.attrs = tok.attrs.filter((a) => a[0] !== 'style');
        const m = /text-align:\s*(left|center|right)/.exec(style);
        if (m) tok.attrJoin('class', `align-${m[1]}`);
      }
      return self.renderToken(tokens, idx, options);
    };
  }

  /**
   * @returns {{html:string, headings:{level:number,id:string,title:string}[]}}
   */
  function render(source, env) {
    state.headings = [];
    const html = md.render(source, env);
    return { html, headings: state.headings };
  }
  return { render, md };
}
