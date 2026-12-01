// Single source of CSP: the meta tag in the template and the web server header (checked by tests/deploy-configs.test.mjs).

/** CSP directives in output order. frame-ancestors has no effect in meta, so it is header-only. */
export function cspDirectives() {
  return [
    ['default-src', ["'none'"]],
    ['script-src', ["'self'", "'wasm-unsafe-eval'"]],
    ['style-src', ["'self'"]],
    ['img-src', ["'self'", 'data:', 'https:']],
    ['connect-src', ["'self'"]],
    ['worker-src', ["'self'"]],
    ['font-src', ["'self'"]],
    ['base-uri', ["'none'"]],
    ['form-action', ["'none'"]],
    ['frame-ancestors', ["'none'"]],
    ['object-src', ["'none'"]],
  ];
}

export function buildCsp({ meta = false } = {}) {
  return cspDirectives()
    .filter(([name]) => !(meta && name === 'frame-ancestors'))
    .map(([name, vals]) => `${name} ${vals.join(' ')}`)
    .join('; ');
}
