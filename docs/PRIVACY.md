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
  by the cache/cleanup settings. A source held for NSFW review keeps one extra
  cache reference until the review is approved, rejected or expires.
- **NSFW reviews**: `nsfw_reviews` stores the requester/chat ids, MIME type,
  score, sampled frame count, original job payload, review status and the
  resolving admin id. It does not store image bytes, message text or frame
  images.
- **Session data**: the WhatsApp Web session is stored in `AUTH_DATA_PATH`
  (default `.wwebjs_auth/`). Treat it like a password.
- **Logs**: structured pino logs may include chat/user identifiers and job IDs,
  but not message text. Keep logs private and rotate them.

## What the bot does not store by default

- Message text is not persisted as a chat archive.
- Media is not published or shared with third parties by the bot.
- The bot does not send analytics to an external service.
- NSFW screening runs locally. Frames, scores and media are not uploaded to a
  moderation API. Admin alerts contain ids, MIME, score and frame count, plus
  the held image/video itself so the configured global admin can review it.

## NSFW screening

The NSFW classifier is a local ONNX model executed by `onnxruntime-node` in a
worker thread. The model file is read from disk; no network request is made
during screening. In-memory frame buffers are discarded after inference.

When a source is held:

- the source stays in the media cache under an extra reference;
- global admins receive a DM with the held image or video attached, plus the
  review id, requester/chat ids, MIME, score and frame count;
- the review row is retained as history after approval/rejection/expiry;
- rejecting or expiring the review releases the pin, after which the normal
  `CACHE_TTL_DAYS` / `CACHE_MAX_BYTES` rules apply.

Approval re-enqueues the original job with a one-time `nsfwOverride`. The
override is stored in the job payload, not in a global setting, and applies only
to that source.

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
SQLite, sharp, ffmpeg-static, `onnxruntime-node` (local inference), and pino.
Review their licenses and privacy practices before production use.
