# Webhook instead of polling (description only, no implementation is shipped)

GitHub Wiki sends a `gollum` event on every edit (repository Settings -> Webhooks -> Events: Gollum).

Outline:
1. A small service (any kind, for example based on `webhookd`/`adnanh/webhook` or your own) that listens **only on 127.0.0.1**
   or on a separate closed endpoint behind a reverse proxy; do not expose the port without a secret.
2. Verify the `X-Hub-Signature-256` signature (HMAC SHA-256 of the request body with a shared secret). The secret is kept in the
   service environment, not in the repository. Requests without a valid signature are rejected with 401.
3. After verification the service runs `systemctl start backend-wiki-update.service` (through a sudoers rule limited to this command
   or through polkit). `update.sh` protects itself from parallel runs (flock) and does not rebuild when nothing has changed.
4. Keep the timer (every 15 minutes) as a safety net: a webhook can get lost.

The `gollum` event is delivered for a public repository; for a private one make sure the wiki is reachable with a deploy key (see README).
