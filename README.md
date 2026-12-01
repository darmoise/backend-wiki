# backend-wiki site

A static site generator that turns a GitHub Wiki (or any folder of markdown pages) into a website with text and voice search and an optional AI assistant. The content (`*.md`) lives in a separate repository (for example the wiki of your project) and is only read; this repository holds the generator, the deployment files and the tests. The site is deployed to your own server or to any static host.

Stack: Node.js >= 20, markdown-it, highlight.js, Pagefind. Client modules (`site/assets/search`, `site/assets/ai`) are native ES modules without a bundler.

## Language

The generated site UI is currently Russian; i18n is out of scope. Search supports Russian transliteration, keyboard-layout fixes and synonyms (`config/synonyms.json`); the AI assistant prompts are Russian. Documentation, comments and developer messages are in English.

## Quick start (local)

Sibling directories: `backend-wiki/` (this repository) and `wiki/` (a clone of your wiki).

```bash
npm ci
npm test                  # unit tests
npm run build             # dist/ (CONTENT_DIR=../wiki, BASE_PATH=/)
npm run verify            # compare dist with the sources, check HTML for CSP compatibility
npm run smoke             # content-independent search check; for explicit cases use `npm run smoke -- 'query=slug1|slug2'` (VERBOSE=1 prints the Pagefind data() fields)
npm run serve             # http://localhost:8080/
```

Build variables:

- `CONTENT_DIR`: directory with the `.md` files (default `../wiki`).
- `BASE_PATH`: URL prefix (default `/`).
- `OUT_DIR`: output directory (default `dist`).
- `SITE_TITLE`: site title (default `Wiki`).
- `EXCLUDE`: comma-separated globs of pages to leave out; empty by default, see [Excluding private pages](#excluding-private-pages).
- `OWN_WIKIS`: comma-separated `owner/repo` list whose GitHub Wiki links are rewritten into internal links (empty by default; see below).
- `PAGEFIND=0`: skip search indexing.
- `ZIP_FILE`: archive path (only for `npm run pack`, default `dist.zip`).
- `REPORT_FILE`: build report path. By default `build-report.json` in the project root (it is in `.gitignore`); `update.sh` writes `releases/<name>.report.json`. It is always outside `dist/` because it contains the names of excluded files and server paths.
- `SMOKE_QUERY`: optional query for the search smoke check (see `pack` below).

`verify` fails the build if the output contains a string that looks like an API key (`sk-` followed by 20+ characters, or `<prefix>_sk_` followed by 16+). If a wiki page legitimately shows such an example, write it so it does not match (`sk-...`, `sk-<your-key>`, or shorter than 20 characters).

Search synonym dictionary: `config/synonyms.json` (`{"postgres": ["pg", "postgresql"], ...}`; the format is checked at build time).

### Excluding private pages

By default every page of `CONTENT_DIR` is published except service directories (`node_modules`, `.git`, `.github`, `.idea`, `dist`, `site-generator`). Nothing else is hidden automatically: you must set `EXCLUDE` (and `OWN_WIKIS`) explicitly, otherwise all pages end up on the site and in `dist.zip`, and links to your own wiki are treated as external. The build prints `EXCLUDE: N pattern(s)` and warns when no pattern is set.

- GitHub Actions: Settings -> Secrets and variables -> Actions -> Variables: create `EXCLUDE` (for example `private/**,drafts/*.md`) and `OWN_WIKIS` (for example `<owner>/<repo>`; when empty the workflow uses the current repository). Do this before the first workflow run.
- systemd: uncomment `Environment=EXCLUDE=...` and `Environment=OWN_WIKIS=...` in the installed `backend-wiki-update.service`, then `sudo systemctl daemon-reload`.
- cron: set `EXCLUDE=...` and `OWN_WIKIS=...` at the top of the crontab (see `deploy/cron.example`).
- Manual build: pass them in the environment, for example `EXCLUDE='private/**' OWN_WIKIS='<owner>/<repo>' npm run build`.

Things to know:

- Repository variables are not secrets: they are visible in a public repository and can show up in public Actions logs (only secrets are masked). The build and the workflow summary print only the number of patterns and excluded pages. Prefer neutral patterns such as `private/**` over descriptive file names.
- Excluding a page hides it only on the generated site. The GitHub Wiki of a public repository is itself public, so keep truly private material somewhere else.
- `OWN_WIKIS` must list every wiki whose links should stay internal; otherwise such links stay external (the build warns about it).
- A change of `BASE_PATH`, `EXCLUDE`, `SITE_TITLE`, `OWN_WIKIS` or `CONTENT_DIR` triggers a rebuild in `update.sh`.

## Deploying to your own server

Directories on the server: `/srv/backend-wiki/app` (clone of this repository), `/srv/backend-wiki/wiki` (clone of the wiki), `app/current` -> the active release.

```bash
git clone <repo-url> /srv/backend-wiki/app
WIKI_URL=https://github.com/<owner>/<repo>.wiki.git /srv/backend-wiki/app/scripts/init.sh   # clones the wiki, npm ci, first build
```

`WIKI_URL` is required when `CONTENT_DIR` is not a git clone yet.

Next (as root): a web server, `deploy/Caddyfile.example` (recommended, Caddy >= 2.8, automatic HTTPS) or `deploy/nginx.conf.example`; automatic updates with `deploy/backend-wiki-update.{service,timer}` (every 15 minutes) or `deploy/cron.example`; a webhook is only described in `deploy/webhook.md`. Details, the `wikisite` user and permissions: `deploy/README.md`. The domain in the examples is `wiki.example.com`.

`scripts/update.sh`: flock (`.update.lock` in the project directory) -> `git pull --ff-only` of the wiki -> build into `releases/<time>-<wikiSha>-<appSha>` -> `verify` and a content-independent search check (the index is not empty; `SMOKE_QUERY` or an empty search returns results) -> atomic switch of `current` -> keep the 5 latest releases (`KEEP_RELEASES`). On failure `current` is left unchanged and the release is marked `.failed`. A rebuild happens when the wiki or application sha changes, or when `BASE_PATH`, `EXCLUDE`, `SITE_TITLE`, `OWN_WIKIS` or `CONTENT_DIR` change (set in the unit file); `--force` rebuilds unconditionally. Report: `releases/<name>.report.json`. Code update: `git pull && npm ci && scripts/update.sh`.

Private wiki: create a read-only deploy key, add its public part to the repository settings and clone over SSH (`WIKI_URL=git@github.com:<owner>/<repo>.wiki.git`). Never put tokens into scripts or URLs.

HTTPS is mandatory: the microphone and Web Speech work only in a secure context.

### Manual deploy to Cloudflare Pages / any static host

One command builds the site and packs `dist` into `dist.zip` (the contents of `dist` are at the ROOT of the archive, `index.html` without an outer folder). Only Node is needed; it works on Windows too. Run `npm run pack`, not `npm pack`.

```bash
npm ci
CONTENT_DIR=../wiki BASE_PATH=/ npm run pack
```

```powershell
npm ci
$env:CONTENT_DIR="..\wiki"; $env:BASE_PATH="/"; npm run pack
```

Result: `dist.zip` in the project root (in `.gitignore`); another path: `ZIP_FILE=...` (the directory must exist, it cannot be inside `dist/`).

What `pack` does: `build` -> `verify` -> `smoke --generic` (skipped with `PAGEFIND=0`, `--skip-smoke` or without an index) -> zip. The generic smoke check passes when the index is not empty and `SMOKE_QUERY` (if set) or an empty search returns results. The build report (`REPORT_FILE`) and service files (`.wiki-site-build`, everything starting with `.`, `.DS_Store`, `Thumbs.db`, `desktop.ini`) are not included in the archive. The archive is written to a temporary file and replaces the old one only on success. Flags (after `--`: `npm run pack -- --strict`): `--no-build` (pack an existing dist; verify still runs and needs the same environment as the build: `CONTENT_DIR`, `EXCLUDE`, `OWN_WIKIS`, `BASE_PATH`, `OUT_DIR`; the OWN_WIKIS warning then reads the existing build report and is marked "(from the existing report)", as the report may be stale), `--skip-smoke`, `--strict` (or `PACK_STRICT=1`), `--help`. Exit codes: 0 success (warnings possible); 1 build/verify/smoke failed or was interrupted; 2 environment/arguments; 3 limits exceeded in `--strict`; 4 zip write error; 130 interrupted. If the smoke check fails on your wiki (no indexed pages), run with `--skip-smoke` or set `SMOKE_QUERY`.

Cloudflare Pages: Workers & Pages -> Create -> Pages -> Upload assets -> drag in `dist.zip`. Pages provides HTTPS itself. `BASE_PATH` must be `/` (the site is at the domain root); `404.html` is generated.

Cloudflare limits: the Direct Upload dashboard accepts up to 1000 files and 25 MiB per file. With more files use `npx wrangler pages deploy dist --project-name=<name>` (takes a directory, not a zip; wrangler is not a project dependency). Site limits: 20,000 files on Free (100,000 on paid plans with `PAGES_WRANGLER_MAJOR_VERSION=4`), 25 MiB per file. The script warns when they are exceeded; in `--strict` more than 20,000 files or 25 MiB per file is an error (exit code 3), while more than 1000 files stays a warning.

AI assistant on a static host: the built-in CSP allows `connect-src 'self'` only, so without a same-origin `/llm/v1` proxy the assistant does not work out of the box; see [Using an external OpenAI-compatible endpoint](#using-an-external-openai-compatible-endpoint) below.

WARNING (security): the CSP is set only through `<meta http-equiv>`; no `_headers` file is created. On Cloudflare Pages without `_headers` there is no `frame-ancestors` and no other measure that works only through HTTP headers (`build/csp.mjs` drops `frame-ancestors` for the meta tag). This is weaker than deploying to your own server (Caddy/nginx from `deploy/`). Adding `_headers` is intentionally not done by default.

### Building the archive in GitHub Actions

The workflow `.github/workflows/build-dist-zip.yml` builds `dist.zip` (the same `npm run pack`) when the wiki is edited (`gollum`), on push to `main` and manually (Actions -> Build dist.zip -> Run workflow). It does not deploy anywhere; no tokens or secrets are needed. It reads the repository variables `EXCLUDE`, `OWN_WIKIS` (default: the current repository) and `SITE_TITLE`; see [Excluding private pages](#excluding-private-pages).

- Download: Actions -> run -> Artifacts -> `dist.zip` (the file as is, not a zip inside a zip; GitHub login required; kept for 14 days, set by `RETENTION_DAYS` in the workflow). Then Cloudflare Pages -> Upload assets.
- Wiki events (`gollum`) fire only if the workflow is already in `main`; a `gollum` run builds the application from `main` and takes the wiki at the latest HEAD.
- No `_headers` file is created: see "WARNING (security)" above.
- For a public repository no tokens are needed; for a private one `GITHUB_TOKEN` is usually enough (not verified).

## Search

A custom UI on top of the Pagefind JS API. A query is expanded into up to 6 variants (the original, Russian<->Latin transliteration, wrong keyboard layout, synonyms, the nearest vocabulary terms from `assets/vocab.json`) and the results are merged with RRF (original weight 1.0, the rest 0.7). Keys: `/` focuses the search, Esc closes it, arrows move through the results. In-page highlighting uses `?highlight=...`.

Voice input uses the browser Web Speech API (Chrome/Edge/Safari; the button is disabled in Firefox), languages ru-RU / en-US. **Privacy:** the audio is recognized by the browser vendor's service; our server never receives audio. Whisper and server-side recognition are not used.

## AI assistant (optional)

Works with an OpenAI-compatible API server (chat completions with SSE streaming only; tools and embeddings are not used). Two features: "refine" (only the query text is sent) and "ask" (an answer based on the found sections with `[n]` links). The AI is called **only when you press a button**; without settings the buttons are inactive. Settings (the gear in the header): Base URL, model (default `claude-sonnet-5-5`), key, number of sections, a preview of what is sent. **The key is stored only in the browser** (localStorage or, with the checkbox, sessionStorage); it never reaches the build, logs or URLs, and the "erase all" button removes it. Requests are paid. Any script on the page and browser extensions can read the key from storage, so the site uses a strict CSP and an HTML sanitizer for `.md` content, and has no third-party scripts.

### Using an external OpenAI-compatible endpoint

- By default the site works with `/llm/v1`, a same-origin reverse proxy on your server (`deploy/*` proxies only `POST /llm/v1/chat/completions` and `GET /llm/v1/models` to `https://router.example.com/v1`, strips `Origin`, `Referer`, `Cookie` and forwarding headers, does not log requests). The built-in CSP allows `connect-src 'self'` only, no CORS is needed. On a static host without a proxy (e.g. Cloudflare Pages) the AI assistant therefore does not work out of the box.
- To call an external endpoint directly:
  1. Enable CORS on the provider for the site origin (and `http://localhost:<port>` for development): preflight -> 204, `Access-Control-Allow-Origin: <origin>` (+ `Vary: Origin`), `Allow-Methods: GET, POST, OPTIONS`, `Allow-Headers: Authorization, Content-Type` (explicitly: `*` does not cover Authorization), `Expose-Headers: Retry-After`. Check without a key: `scripts/check-llm-cors.sh [BASE_URL] [ORIGIN]`.
  2. Append the provider origin to `connect-src` in every HTML file of the built `dist` (each page carries its own meta CSP, including `404.html`). Replace `https://api.example.com` with your origin.
     - Linux/macOS (GNU sed; on macOS BSD sed use `sed -i ''`):
       ```bash
       find dist -name '*.html' -exec sed -i "/http-equiv=\"Content-Security-Policy\"/s|connect-src 'self';|connect-src 'self' https://api.example.com;|g" {} +
       ```
     - PowerShell:
       ```powershell
       Get-ChildItem dist -Recurse -Filter *.html | ForEach-Object { $t = [IO.File]::ReadAllText($_.FullName); [IO.File]::WriteAllText($_.FullName, [regex]::Replace($t, '(<meta http-equiv="Content-Security-Policy"[^>]*?)connect-src ''self'';', '$1connect-src ''self'' https://api.example.com;'), (New-Object Text.UTF8Encoding $false)) }
       ```
  3. If you use `dist.zip`, repack after editing: `npm run pack -- --no-build` (use the same environment as for the build: `CONTENT_DIR`, `EXCLUDE`, `OWN_WIKIS`, `BASE_PATH`, `OUT_DIR`; otherwise verify fails on the page count).
  4. Notes: this weakens the CSP (scripts on the page can send data, including the key from storage, to that origin); the edit is lost on every rebuild and must be repeated after each build (including CI); the origin is visible to anyone who views the page source.

### Security of /llm/ as a relay

The key is client-side and is not stored on the server: a stranger without their own key cannot spend anything (the API server returns 401), so your key cannot be drained. The residual risk is that someone uses your server as a relay with their own key (load, traffic, the server IP); this does not matter if the site is reachable only from a local network. Mitigations: only two paths and methods (everything else is 404/405), a per-IP request limit (nginx `limit_req`; not enabled in Caddy without a module), a 1 MB body limit, bodies and headers are not logged.

### Diagnostics

1. `scripts/check-llm-cors.sh` -> FAIL: enable CORS on the API server or use the `/llm/v1` proxy.
2. Proxy check: `curl -i https://<domain>/llm/v1/models -H 'Authorization: Bearer <key>'` -> 200 (enter the key yourself in your own terminal).
3. 401/403 through the proxy: check that `Origin`/`Referer` are stripped and `Host = router.example.com` (the upstream host from your proxy config).
4. Responses arrive in one chunk: check buffering/gzip on `/llm/` (`proxy_buffering off`, `flush_interval -1`, no `encode`).
5. "blocked by CORS" / CSP violation in DevTools: a direct URL without the CORS/CSP steps above; use `/llm/v1`.
6. 429 / insufficient funds: the quota of your key.

## Content security

Raw HTML from `.md` goes through a whitelist of tags and attributes (`build/sanitize.mjs`: `on*`, `style`, `srcdoc`, `javascript:`/`data:` in links and comments are removed; template-reserved `id` values are dropped against DOM clobbering). CSP: `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data: https:; connect-src 'self'; worker-src 'self'; ...` (as a web server header and as a meta tag); no inline scripts or styles. Table column alignment uses `align-*` classes, not `style`. The policy is widened only when a violation shows up in the browser console, minimally, and the change is recorded here.

## Not verified (needs a browser/environment)

Not checked automatically and requires manual verification: CSP compatibility (`wasm-unsafe-eval`, `worker-src 'self'`, `style-src 'self'`) with Pagefind and the wasm MIME type on the web server; several `?highlight=` values in `PagefindHighlight` (Pagefind code has `getAll`); SSE streaming in a live browser; microphone and Web Speech; `<dialog>`; the `Caddyfile` syntax (`handle`, `uri replace`, `header_up -...`, `log_skip`) and `nginx.conf` (`caddy validate` / `nginx -t` were not run in the development environment); `shellcheck`. Manual checklist (adapt the example queries to your content):

1 searching for a term finds its page; 2 the same term typed in transliteration or in the wrong keyboard layout finds it too; 3 a synonym from `config/synonyms.json` finds the page; 4 an empty or 1-character query does not break anything; 5 highlighting after navigation; 6 microphone in Chrome: a spoken term -> results; 7 microphone denied -> a clear message; 8 Firefox: the button is disabled with a hint; 9 without AI settings the AI buttons are inactive; 10 saving settings, the key is masked and not visible in the UI after a reload; 11 "erase" clears localStorage and sessionStorage; 12 the "check" button via the `/llm/v1` proxy returns models and a test; 13 the first "ask" shows the consent and a preview; 14 the answer streams, `[1]` leads to the section; 15 "stop" interrupts; 16 a wrong key -> a clear text without the key; 17 DevTools: no CSP violations, no requests to third-party domains, the key is not visible in Network URLs or in the HTML.

## Structure

`build/` (config, discover, render, sanitize, csp, vocab, build, verify, serve, smoke-search, zip), `site/` (template, assets: app, theme-init, search/*, ai/*), `config/synonyms.json`, `deploy/`, `scripts/` (init, update, check-llm-cors, pack), `tests/`, `.github/workflows/`.
