#!/usr/bin/env bash
# First-time setup (idempotent, no root): wiki -> ../wiki, npm ci, first build.
# Run from anywhere: scripts/init.sh. Variables: WIKI_URL, CONTENT_DIR, BASE_PATH.
# For a private wiki use an SSH URL and a deploy key (see README); never embed tokens in the script/URL.
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"
CONTENT_DIR="$(realpath -m "${CONTENT_DIR:-$APP_DIR/../wiki}")"
WIKI_URL="${WIKI_URL:-}"

need() { command -v "$1" >/dev/null 2>&1 || { echo "Not found: $1" >&2; exit 1; }; }
need git
need node
need npm
need flock
node_major="$(node -p 'process.versions.node.split(".")[0]')"
if [[ "$node_major" -lt 20 ]]; then
  echo "Node.js >= 20 is required, found $(node -v)" >&2
  exit 1
fi

if [[ -d "$CONTENT_DIR/.git" ]]; then
  echo "wiki already cloned: $CONTENT_DIR, updating"
  git -C "$CONTENT_DIR" pull --ff-only
else
  if [[ -e "$CONTENT_DIR" && -n "$(ls -A "$CONTENT_DIR" 2>/dev/null)" ]]; then
    echo "CONTENT_DIR exists but is not a git clone: $CONTENT_DIR" >&2
    exit 2
  fi
  if [[ -z "$WIKI_URL" ]]; then
    echo "WIKI_URL is required (e.g. https://github.com/<owner>/<repo>.wiki.git)" >&2
    exit 2
  fi
  echo "cloning $WIKI_URL -> $CONTENT_DIR"
  git clone "$WIKI_URL" "$CONTENT_DIR"
fi

npm ci
mkdir -p releases
CONTENT_DIR="$CONTENT_DIR" "$APP_DIR/scripts/update.sh" --force

cat <<MSG

Done. Next steps (root required):
  1. Web server: deploy/Caddyfile.example (recommended) or deploy/nginx.conf.example; root = $APP_DIR/current
  2. Auto-update: deploy/backend-wiki-update.service + .timer (systemctl enable --now backend-wiki-update.timer) or deploy/cron.example
  3. Check: curl -I https://<domain>/ ; the microphone and Web Speech only work over HTTPS.
MSG
