# Changelog

All notable changes to this project are documented here.

## [Unreleased]

### Changed

- Global admins (`ADMIN_NUMBERS`) are exempt from the rolling daily quota and no
  longer create `quota_ledger` rows.
- Rejecting an NSFW review no longer notifies the requester. The admin who ran
  `#nsfw reject` receives the confirmation instead.
- Removed per-chat modes (`OFF`, `MENTION_ONLY`, `COMMAND_ONLY`, `AUTO`) and the
  `#mode` command. The bot is now command-only in private chats and groups:
  media is converted only by `#sticker` / `#audio`, and plain media or text is
  ignored. The automatic-media burst guard and its `AUTO_BURST_*` settings were
  removed with it.
- Removed the `#group name` / `#group author` command and group-level rights.
  Rights are personal again: `#name` / `#author` per user, with the member
  display name, bot display name and `DEFAULT_STICKER_*` values as fallbacks.

### Fixed

- Video frame extraction and sticker conversion now recover from FFmpeg 7's
  `Invalid color range` / `Invalid color space` error by rewriting the reserved
  H.264/HEVC colour metadata with a bitstream filter. `ffmpeg-static` is pinned
  to the FFmpeg 6.0 build that handles these files directly.
- Synthetic WhatsApp ids such as `0@c.us` are rejected before a welcome or text
  job is queued. This was the cause of `WhatsApp sendText timed out after
  60000ms` on first contact.
- `#audio` on a silent video now sends a clear "no audio track" notice and stops
  instead of creating a dead-letter job and an admin alert.
- `audio_sticker` jobs no longer crash with `Cannot read properties of undefined
  (reading 'slice')`; the duplicate check now uses the job's source SHA-256.
- Animated WebP sources are inspected for NSFW with sharp instead of ffmpeg's
  WebP decoder, which rejects some valid files with `image data not found`.
- Oversized stickers are re-encoded through an adaptive ladder of quality,
  dimension and FPS profiles. If an animated sticker still cannot fit, a static
  frame is sent instead of failing the job.
- Audio-sticker covers use the extracted audio duration for animated images too.
- Exhausted quotas now drop the job immediately instead of deferring it 50 times
  and sending a duplicate notice on every retry.
- Commands now require the `#` prefix. Plain `audio`/`sticker` text or a video
  caption is treated as ordinary text, never as a command.
- The maximum input size is now 100 MiB (was 16 MiB), so longer videos are no
  longer rejected before conversion.
- A durable `send_ledger` claims outgoing stickers immediately before send. It
  prevents duplicates from retries, album items, redeliveries and multiple jobs
  (exact content plus a short per-chat burst for sound stickers).
- A double-tapped `#audio` or `#sticker` command no longer creates two ingest
  jobs, two acknowledgements or two media sends for the same source.
- Audio requests are deduplicated by content hash and the "processing" ack is
  throttled, so duplicate WhatsApp events cannot send two sound stickers or two
  identical acknowledgement bubbles.
- WhatsApp albums repeat the same caption on each item. `#audio`/`#sticker`
  captions in a short burst are now collapsed into one command, so a two-video
  album no longer produces two stickers for one visible caption.
- A pending normal sticker is cancelled when `#audio` is requested for the same
  image/video before the normal sticker is sent, avoiding two stickers for one
  source.
- Duplicate automatic media events for the same content now send one normal
  sticker instead of two, while explicit `#sticker` requests still work.
- Missing `WWebJS` helpers during sound-sticker preparation are treated as a
  safe retryable failure (nothing was sent yet) instead of an immediate dead
  letter.
- The internal dead-letter admin alert is no longer delivered into the
  requester's own private chat, including when WhatsApp uses a `@lid` id.

### Added

- The quantized NSFW ONNX model (83 MiB, Apache-2.0) is now tracked in the
  repository, so a fresh clone can start the NSFW filter without a manual
  download.
- `docker-compose.image.yml` for running an imported/pre-built image without a
  local build step.
- Measured Docker container resource usage in the deployment documentation,
  with an illustrated resource card.
- AUTO-mode burst protection (`AUTO_BURST_*`): extra automatic media is dropped
  with one notice instead of monopolising the queue.
- Durable notice budgets (`notice_budget` table): at most 3 quota notices per
  user/window, plus capped error, rate-limit and dead-letter admin notices.
- Human-like send pacing (`HUMANIZE_*`): random delays, typing indicators and
  per-chat serialization.
- Dedicated `logs/errors.log` JSON error stream with stack traces.
- `#nsfw approve all` and `#nsfw reject all`, and approval/rejection commands are
  rendered as inline code inside the review alert for easy copying.
- Limits → NSFW → bridge/conversion ordering with a quota preflight before media
  download.

## [1.0.0] - 2026-12-01

### Added

- Durable SQLite job queue with leases, heartbeats and startup recovery.
- Rolling 24-hour atomic quotas, three-scope token-bucket rate limits and fair
  scheduling with per-user concurrency limits.
- Image, video, GIF and WebP sticker pipeline (512×512, ≤ 1 MB).
- Arabic onboarding, English commands and per-user/group/global rights.
- Group modes: `OFF`, `AUTO`, `MENTION_ONLY`, `COMMAND_ONLY`.
- Experimental embedded sound stickers via an internal WhatsApp Web bridge. If
  the bridge or the send fails, the bot replies with a clear Arabic error and
  sends no partial sticker or voice note; there is no two-message fallback.
- `#audio` / `#sound` on videos, voice notes and media documents (including
  video/audio files sent as WhatsApp documents).
- Sound-sticker sends are confirmed via WhatsApp `ack`; fractional audio
  durations are rounded to an integer, and video covers are animated and
  center-cropped to a square so tall or wide videos no longer show transparent
  or black letterbox bars. The animated cover is generated for the same duration
  as the extracted audio, so it no longer loops while longer audio is playing.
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
