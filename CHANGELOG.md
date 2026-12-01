# Changelog

All notable changes to this project are documented here.

## [1.0.0] - 2026-12-01

### Added

- Durable SQLite job queue with leases, heartbeats and startup recovery.
- Rolling 24-hour atomic quotas, three-scope token-bucket rate limits and fair
  scheduling with per-user concurrency limits.
- Image, video, GIF and WebP sticker pipeline (512×512, ≤ 1 MB).
- Arabic onboarding, English commands and per-user/group/global rights.
- Group modes: `OFF`, `AUTO`, `MENTION_ONLY`, `COMMAND_ONLY`.
- Experimental embedded sound stickers via an internal WhatsApp Web bridge,
  with automatic safe fallback to a sticker plus a separate voice note.
- `#audio` / `sound` on videos and voice notes.
- Group welcome on `group_join` and first-message fallback.
- `/healthz`, `/readyz`, `/metrics`, structured pino logs.
- Docker Compose, systemd/PM2 deployment notes and full documentation.
- Arabic-first landing page in `site/` with SEO metadata, JSON-LD, Open Graph,
  sitemap and a 50-hashtag tag cloud.
- GitHub Actions for tests and GitHub Pages deployment.

### Notes

- `whatsapp-web.js@1.34.8` does not officially expose sound stickers. The
  embedded path is experimental and may break after a WhatsApp Web update.
- The public bot number is intentionally changeable and must be updated if the
  account is banned.
