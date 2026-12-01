# Deploying to your own server

Directories: `/srv/backend-wiki/app` (clone of this repository), `/srv/backend-wiki/wiki` (clone of your wiki), `/srv/backend-wiki/app/current` -> the active release.

## User and permissions
```bash
sudo useradd --system --create-home --home-dir /srv/backend-wiki --shell /usr/sbin/nologin wikisite
sudo chmod 755 /srv/backend-wiki          # the web server must be able to reach app/releases
sudo -u wikisite git clone <repo-url> /srv/backend-wiki/app
sudo -u wikisite env WIKI_URL=https://github.com/<owner>/<repo>.wiki.git /srv/backend-wiki/app/scripts/init.sh
```
Only `wikisite` runs the build (umask 022: directories 755, files 644); the Caddy/nginx user reads `releases/`.

## Excluding private pages
Set `EXCLUDE` and `OWN_WIKIS` BEFORE the first update (see `backend-wiki-update.service`, `cron.example` and the main README, "Excluding private pages"). By default all pages are published.

## Web server
- Caddy (recommended, version >= 2.8): `Caddyfile.example` -> `/etc/caddy/Caddyfile`, `caddy validate`, `systemctl reload caddy`.
- nginx: `nginx.conf.example` (split the http and server blocks into separate configs), `nginx -t`, certbot.
- HTTPS is mandatory: the microphone and Web Speech work only in a secure context.

## Automatic updates
`backend-wiki-update.service` + `.timer` (every 15 minutes) or `cron.example`. Webhook: `webhook.md`.
Code update: `cd /srv/backend-wiki/app && git pull && npm ci && scripts/update.sh` (a rebuild happens because the application sha changes).

## Protecting the site (optional)
The AI key is stored only in the browser, so protecting the site is not required. If the site must be closed, examples (commented out in the configs):
Caddy `basic_auth { user <hash> }`, nginx `auth_basic` + `.htpasswd`, or an IP/VPN restriction.
