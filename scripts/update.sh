#!/usr/bin/env bash
# Site update: pull wiki -> build into releases/<time>-<wikiSha>-<appSha> -> checks -> atomic switch of the current symlink.
# Usage: scripts/update.sh [--force]. Logs go to stdout (journald); no secrets.
# A rebuild with unchanged shas also happens when BASE_PATH/EXCLUDE/SITE_TITLE/OWN_WIKIS/CONTENT_DIR change; otherwise use --force.
# Variables: APP_DIR, CONTENT_DIR (default ../wiki), BASE_PATH (/), KEEP_RELEASES (5), EXCLUDE etc. from build/config.mjs.
# For tests: SKIP_PULL=1, WIKI_SHA / APP_SHA (sha override when the directory is not a git repository).
set -euo pipefail

APP_DIR="${APP_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
cd "$APP_DIR"
CONTENT_DIR="$(realpath -m "${CONTENT_DIR:-$APP_DIR/../wiki}")"
BASE_PATH="${BASE_PATH:-/}"
KEEP="${KEEP_RELEASES:-5}"
FORCE=0
[[ "${1:-}" == "--force" ]] && FORCE=1
umask 022 # directories 755, files 644: the web server (another user) must be able to read releases/

log() { echo "[$(date -u +%FT%TZ)] update: $*"; }

# lock in the project directory (with PrivateTmp=true and in cron, /tmp is not shared)
exec 9>"$APP_DIR/.update.lock"
if ! flock -n 9; then
  log "another run is already in progress, exiting"
  exit 0
fi

sha_of() { # $1 directory; empty if not a git repo
  git -C "$1" rev-parse --short=7 HEAD 2>/dev/null || true
}

if [[ "${SKIP_PULL:-0}" != "1" && -d "$CONTENT_DIR/.git" ]]; then
  log "git pull --ff-only in $CONTENT_DIR"
  if ! git -C "$CONTENT_DIR" pull --ff-only; then
    log "ERROR: pull failed (force-push or no network). Resolve manually: git -C '$CONTENT_DIR' fetch && git -C '$CONTENT_DIR' reset --hard origin/<branch>"
    exit 1
  fi
fi

wikiSha="${WIKI_SHA:-$(sha_of "$CONTENT_DIR")}"
appSha="${APP_SHA:-$(sha_of "$APP_DIR")}"
wikiSha="${wikiSha:-nogit}"
appSha="${appSha:-nogit}"

# The "nothing changed" key = sha + hash of significant build variables (changing BASE_PATH, EXCLUDE... triggers a rebuild).
buildKey="$(printf '%s\n' "$BASE_PATH" "${EXCLUDE:-}" "${SITE_TITLE:-}" "${OWN_WIKIS:-}" "$CONTENT_DIR" | sha256sum | cut -c1-16)"

if [[ -L current && "$FORCE" != "1" ]]; then
  curName="$(basename "$(readlink -f current)")"
  curKey="$(cat "$APP_DIR/releases/$curName.buildkey" 2>/dev/null || true)"
  if [[ "${curName#*-}" == "$wikiSha-$appSha" && "$curKey" == "$buildKey" ]]; then
    log "no changes (wiki=$wikiSha app=$appSha), current release $curName"
    exit 0
  fi
fi

mkdir -p releases
name="$(date -u +%Y%m%dT%H%M%SZ)-$wikiSha-$appSha"
release="$APP_DIR/releases/$name"
log "building $name"
if [[ -z "${EXCLUDE:-}" ]]; then
  log "WARNING: EXCLUDE is empty: all pages will be published"
fi

fail() {
  log "ERROR: $1; current is unchanged"
  rm -rf "$APP_DIR"/releases/*.failed "$APP_DIR"/releases/*.failed.report.json
  [[ -d "$release" ]] && mv "$release" "$release.failed"
  [[ -f "$release.report.json" ]] && mv "$release.report.json" "$release.failed.report.json"
  exit 1
}

# build report (excluded file names, paths) lives next to the release, not in the public directory
export CONTENT_DIR BASE_PATH OUT_DIR="$release" REPORT_FILE="$release.report.json"
node build/build.mjs || fail "build"
node build/verify.mjs || fail "verify"
node build/smoke-search.mjs --generic || fail "search check"
chmod -R a+rX "$release"
printf '%s' "$buildKey" > "$release.buildkey"

# atomic symlink replacement
ln -sfn "releases/$name" current.tmp
mv -T current.tmp current
log "current -> $name"

# keep the last KEEP releases (never delete current)
curTarget="$(readlink -f current)"
i=0
while IFS= read -r dir; do
  i=$((i + 1))
  if [[ $i -gt $KEEP && "$(readlink -f "$dir")" != "$curTarget" ]]; then
    log "removing old release $(basename "$dir")"
    rm -rf "$dir" "$dir.report.json" "$dir.buildkey"
  fi
done < <(find "$APP_DIR/releases" -mindepth 1 -maxdepth 1 -type d -name '2*' ! -name '*.failed' | sort -r)
log "done"
