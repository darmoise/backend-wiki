export const ALLOWED_TAGS = new Set(
  ('a abbr b blockquote br caption code col colgroup dd del details div dl dt em h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ' +
    'ol p pre s small span strong sub summary sup table tbody td tfoot th thead tr u ul').split(' '),
);

export function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const TAG_NAME = /^<\/?([A-Za-z][A-Za-z0-9-]*)/;

/** Tag name for an inline token; null means the construct has no name (comment, <!DOCTYPE>, <?...?>, CDATA). */
export function tagName(raw) {
  const m = TAG_NAME.exec(raw);
  return m ? m[1].toLowerCase() : null;
}
