# Privacy and data handling

This document describes the default behavior of the bot. Operators can change
retention and cache settings through environment variables, so review your own
deployment before making promises to users.

## What the bot stores

- **Job state in SQLite**: message/job identifiers, chat and user identifiers,
  timestamps, state transitions, error codes, quota reservations and
  idempotency keys. This is required for crash-safe processing and duplicate
  prevention.
- **Media files**: downloaded source media and generated stickers are stored in
  `DATA_DIR/media/` for processing and the SHA-256 cache. Old files are removed
  by the cache/cleanup settings.
- **Session data**: the WhatsApp Web session is stored in `AUTH_DATA_PATH`
  (default `.wwebjs_auth/`). Treat it like a password.
- **Logs**: structured pino logs may include chat/user identifiers and job IDs,
  but not message text. Keep logs private and rotate them.

## What the bot does not store by default

- Message text is not persisted as a chat archive.
- Media is not published or shared with third parties by the bot.
- The bot does not send analytics to an external service.

## Recommendations for operators

1. Use a dedicated WhatsApp account and a dedicated host.
2. Keep `.env`, `data/`, `.wwebjs_auth/` and logs out of Git.
3. Restrict filesystem permissions to the service user.
4. Set a short cache TTL and a reasonable cache size.
5. Back up the database and session securely; encrypt backups at rest.
6. Tell users what the bot stores and how to contact the operator.

## Data deletion

To delete all bot data, stop the process and remove `data/` and
`.wwebjs_auth/`. Removing the session requires scanning the QR code again.

## Third parties

The bot uses WhatsApp Web through `whatsapp-web.js`, Chromium/Puppeteer,
SQLite, sharp, ffmpeg-static and pino. Review their licenses and privacy
practices before production use.
