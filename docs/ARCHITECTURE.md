# Architecture

## 1. Design goals

The bot is a single-process, crash-safe WhatsApp sticker service. Every unit of
work that can fail (download, conversion, send, welcome, notice) is persisted in
SQLite before it runs. In-memory maps are caches only: losing them never loses
work.

Non-negotiable properties:

- **SQLite is the only source of truth.** Jobs, leases, quota reservations,
  rate-limit buckets, settings, audit entries and the media cache all live there.
- **One WhatsApp session.** One `Client`, one Puppeteer browser, one process per
  bot account. Running two replicas against the same session is unsupported.
- **At-least-once execution with idempotent effects.** A job may be retried
  after a crash, but idempotency keys and cached outputs prevent duplicate
  stickers/messages in normal operation.
- **Bounded resource use.** Worker concurrency, per-user in-flight jobs, media
  sizes, cache size and timeouts are all configurable and enforced.

## 2. Process layout

```
src/index.mjs
├─ config.mjs                 zod-validated, frozen configuration object
├─ logger.mjs                 pino JSON logger (redaction)
├─ db/
│  ├─ connection.mjs          better-sqlite3 + WAL pragmas, IMMEDIATE helper
│  ├─ migrate.mjs             schema_migrations runner
│  └─ repositories/           prepared-statement data access
├─ queue/
│  ├─ queue.mjs               enqueue/claim/heartbeat/complete/fail/defer/sweep
│  ├─ scheduler.mjs           worker loops, timeouts, heartbeats, shutdown
│  └─ states.mjs              job state constants
├─ whatsapp/
│  ├─ client.mjs              LocalAuth, QR/pairing, reconnect, lifecycle events
│  ├─ router.mjs              message → command / ingest / ignore
│  ├─ triggers.mjs            command parsing, mention and media detection
│  └─ sender.mjs              bounded send helpers with retry/timeout
├─ sticker/
│  ├─ pipeline.mjs            sharp/ffmpeg → animated or static WebP
│  ├─ audio-sticker.mjs       capability detection, cover, Opus/OGG extraction
│  ├─ sound-sticker.mjs       experimental page bridge for embedded audio
│  ├─ metadata.mjs            rights sanitisation and send options
│  └─ limits.mjs              MIME families, size checks, retry profiles
├─ domain/
│  ├─ modes.mjs               OFF | MENTION_ONLY | COMMAND_ONLY | AUTO policy
│  ├─ settings.mjs            user > group > global rights inheritance
│  ├─ quota.mjs               rolling-window reservation helpers
│  ├─ ratelimit.mjs           user/group/global token buckets
│  ├─ dedup.mjs               SHA-256 keys and in-memory cooldown
│  └─ onboarding.mjs          Arabic welcome/help text and atomic marking
├─ commands/                  one module per command + registry
├─ http/health.mjs            /healthz, /readyz, /metrics
└─ util/                      errors, backoff, clock, IDs, media I/O, redaction
```

## 3. Startup sequence

1. Load `.env`, validate every variable with zod, build a frozen config.
2. Create the pino logger.
3. Create data/media/temp/auth directories.
4. Open SQLite with `journal_mode=WAL`, `synchronous=NORMAL`,
   `busy_timeout=5000`, `foreign_keys=ON`, `temp_store=MEMORY`.
5. Run pending migrations and create the `schema_migrations` table.
6. Reset `media_cache.ref_count` to 0. References are process-local counts; a
   crash can leave stale counts, and the cache sweep must not be blocked by them.
7. Initialize the NSFW classifier (`NSFW_FILTER_ENABLED=true`). A missing or
   invalid model is a fatal startup error. Then re-acquire media pins for
   pending and still-active approved reviews before any cache sweep can delete
   their sources.
8. Force-expire every `running` lease from the previous process, then sweep.
   Those jobs return to `queued` (or become `dead` at the attempt limit). The
   sweep also expires stale NSFW reviews and releases their pins.
9. Run the initial media-cache and quota maintenance sweep.
10. Detect audio-sticker capability in the installed `whatsapp-web.js` package.
11. Build the router, worker and scheduler. HTTP starts immediately, but the
    scheduler only starts when the WhatsApp client emits `ready`.
12. Wait for the client to become ready within `READY_TIMEOUT_MS`. Failure is a
    fatal startup error.

The scheduler is paused on `disconnected` and resumed on the next `ready`
event, so jobs are not sent through a dead browser.

## 4. Job model

Job types:

| Type | Purpose |
|---|---|
| `text` | Any user-facing message: replies, welcome, notices, admin alerts |
| `nsfw_preview` | Send the held image/video to a global admin with the review text as caption; falls back to a plain `text` alert if it dead-letters |
| `ingest` | Download the WhatsApp media, detect its real type, hash it, cache it, then enqueue the conversion job |
| `sticker` | Reserve quota, convert/reuse a WebP, send it, consume quota |
| `audio_sticker` | Experimental audio variant of `sticker`; automatic audio is feature-flagged, while explicit `#audio` can request it on demand. Failure produces a clear error, never a partial sticker/voice pair |

Two-phase processing separates expensive network I/O from expensive CPU work
and gives a stable fingerprint before scheduling conversion:

```
WhatsApp message
      │
      ▼
router.handleMessage
      │  mode policy, welcome, command/rate-limit checks
      ├── command ──► commands/* ──► enqueue text reply
      │
      └── media ───► enqueue ingest (idempotency = chat+user+message id)
                          │
                          ▼
                 downloadMedia() → file-type sniff → SHA-256
                          │  store data/media/sources/<sha>.<ext>
                          │  upsert media_cache
                          ▼
                 enqueue sticker / audio_sticker
                 (idempotency = chat+user+request id+sha256)
                          │
                          ▼
                 reserve quota → reuse cached WebP or convert
                          │  send via sender → consume quota
                          ▼
                 result_json recorded, lease released
```

### States

```
queued ──claim──► running ──success──► succeeded
                     │
                     ├──transient──► retrying ──available_at──► running
                     ├──quota/rate──► queued (deferred, same attempt count)
                     └──exhausted──► dead
```

- `failed` is part of the schema/state list for completeness; the current queue
  moves terminal failures directly to `dead`.
- `retrying` is claimable exactly like `queued` once `available_at` passes.
- A deferral increments `payload_json.deferrals`, not `attempts`. After
  `MAX_DEFERRALS`, a permanently blocked job becomes `dead`.

### Leases and heartbeats

Claiming is a single `BEGIN IMMEDIATE` transaction:

1. Select one eligible job (see fairness below).
2. Update it to `running`, set `lease_owner = hostname:pid:nanoid:workerIndex`,
   `lease_expires_at = now + LEASE_TTL_MS`, `heartbeat_at = now`, and keep the
   original `started_at`.
3. Return the updated row.

The scheduler heartbeats every `HEARTBEAT_INTERVAL_MS` (capped at half the
lease). The update only succeeds when `id = ? AND lease_owner = ? AND state =
'running'`, so a worker that lost its lease cannot extend it.

`sweepExpired()` runs at startup and every `SWEEP_INTERVAL_MS`. Each
`running` job whose lease expired increments `attempts`; it becomes `queued`
again or `dead` when `attempts + 1 >= max_attempts`.

### Idempotency

`jobs.idempotency_key` is `SHA-256(logical key)` and is `UNIQUE`. Enqueue uses
`INSERT OR IGNORE` and returns the existing row with `created = false`. Keys:

- `ingest:<chatWaId>:<userWaId>:<requestMessageId>`
- `sticker:<chatWaId>:<userWaId>:<requestMessageId>:<sourceSha256>`
- `cmd-reply:<messageId>:<suffix>`
- `cmd-error:<messageId>`
- `job-notice:<jobId>:<suffix>`
- `welcome:user:<userId>`
- `welcome:group:<chatId>:<cooldownBucket>`

This prevents duplicate conversion jobs and duplicate replies when a message
is delivered twice or a job is retried after a crash.

## 5. Fair scheduling

The claim query:

1. Joins `users` and excludes blocked users.
2. Selects `queued`/`retrying` jobs with `available_at <= now`.
3. Excludes users that already have `MAX_INFLIGHT_PER_USER` jobs in `running`.
4. Orders by:
   - **effective priority** = `priority + floor(waited_seconds / 60)`,
   - **lowest running job count for that user**,
   - **`created_at` ascending** (oldest first).

The aging term ensures a low-priority job cannot starve, and the per-user
in-flight cap ensures one user cannot occupy every worker. `WORKER_CONCURRENCY=0`
computes `max(2, min(32, CPU cores - 1))`.

Worker loops claim independently. SQLite's immediate transaction serialises
claims, so two loops cannot claim the same job.

## 6. Rolling 24-hour quota

The quota is reserved when the `sticker`/`audio_sticker` job starts, not when
media is ingested. This avoids charging users for downloads that fail before
conversion.

Reservation is one immediate transaction:

```sql
SELECT COALESCE(SUM(consumed),0) + COALESCE(SUM(reserved),0) AS used
  FROM quota_ledger
 WHERE user_id = ? AND expires_at > ?;

-- if used + 1 > limit: ROLLBACK and throw QuotaExceeded(retryAfter)
INSERT INTO quota_ledger (id, user_id, job_id, reserved, consumed, created_at, expires_at)
VALUES (?, ?, ?, 1, 0, ?, ?);
```

- Success: `reserved = 0, consumed = 1`.
- Failure/abort: the row is deleted if still unconsumed.
- Re-running a job whose ledger row was already consumed returns a
  `deduplicated` result without sending again.
- Expired rows are deleted by the periodic sweep.
- The limit is `quota.daily_limit` in `settings` when present, otherwise
  `DEFAULT_DAILY_QUOTA`.

The acceptance test runs 100 concurrent reservations against a limit of 10 and
asserts exactly 10 succeed.

## 7. Multi-scope rate limiting

Three independent token buckets are evaluated in one immediate transaction:

| Scope | Key | Default |
|---|---|---|
| `user` | internal user id | 20/min, burst 10 |
| `group` | group id, or `private:<userId>` | 60/min, burst 30 |
| `global` | `global` | 300/min, burst 120 |

Each bucket refills continuously at `perMinute / 60000` tokens per ms, capped at
its burst. If any bucket has fewer than one token, **none** are consumed and a
`RateLimitedError` carries the longest wait.

Where limits apply:

- **Automatic media** (`AUTO`, `MENTION_ONLY`) is checked by the `ingest` worker
  before downloading.
- **Explicit `#sticker` / `#audio`** is checked by the router (once) and the
  ingest job is marked `skipRateLimit` so it is not counted twice.
- **Other commands** are checked by the router.

Rejected automatic media becomes a deferred job (`available_at = now + wait`).
Rejected commands get a short Arabic "slow down" notice, best effort.

A small in-memory TTL cooldown (`RL_COOLDOWN_SECONDS`) also ignores identical
automatic media from the same user. This is a cache; dedup correctness still
comes from SHA-256 and the media cache.

## 8. Media pipeline

### Input validation

- `file-type` inspects the downloaded bytes. The declared WhatsApp MIME is
  never trusted; it is only used for error messages and hints.
- Allowed image types: JPEG, PNG, WebP, GIF, AVIF, BMP, TIFF.
- Allowed video types: MP4, WebM, QuickTime, 3GPP, Matroska.
- Allowed audio types: OGG, Opus, MPEG, MP4, AAC, WAV, WebM.
- Audio sticker requests use the same validated source. Automatic audio
  handling is feature-flagged. Explicit `#audio` extracts the Opus/OGG track and
  uses an experimental internal WhatsApp Web upload bridge to attach it to the
  sticker as one message. `whatsapp-web.js@1.34.8` does not expose official
  `stickerAudio` support, so if the bridge is unavailable or the send fails the
  job raises an `AudioStickerError` and the user receives one clear Arabic
  error. No sticker and no voice note are sent as a fallback.
- The sound-sticker bridge is best-effort and not a public API. It calls
  `client.pupPage.evaluate` to upload the audio through
  `WAWebUploadManager.encryptAndUpload`, attaches the resulting `stickerAudio`
  reference through the message `extra` options, and forces the
  `WAWebSoundStickerGating` checks when that module exists. A send failure logs
  a warning but does not permanently disable the bridge; it is re-probed after
  a reconnect and on the next attempt. Uncertain send failures are non-retryable
  to prevent duplicate messages.
- `MAX_INPUT_MB` (default 16 MB) is enforced both after download and again in
  the conversion path.
- Unrecognised or corrupt data raises `UnsupportedMediaError` /
  `CorruptMediaError`, which produce a polite Arabic reply and never crash the
  process.

### NSFW screening

- `src/nsfw/service.mjs` owns a local binary ONNX classifier
  (`Falconsai/nsfw_image_detection_26`, quantized). It runs in a dedicated
  `worker_threads` worker (`classifier-worker.mjs`), so inference never blocks
  the WhatsApp router or the scheduler.
- Static images are resized to 224×224 RGB with sharp. Videos and animated
  GIF/WebP files are sampled with ffmpeg at up to `NSFW_VIDEO_MAX_FRAMES` evenly
  spaced points across the probed duration. The source score is the maximum
  frame score.
- `labels.json` is the single source of truth for the class order. Exactly one
  label must be `nsfw`; startup prints the chosen index. The 2026 model uses
  index 0 (`nsfw`) and index 1 (`normal`).
- Screening runs in `handleSticker` and in the `video_audio` branch of
  `handleAudioSticker`, after the source is loaded and before any conversion.
  Audio-only sources are skipped.
- A blocked source returns `{ blocked: 'nsfw' }` without sending a sticker. A
  durable `nsfw_reviews` row is created, the source gets an extra
  `media_cache` reference, and global admins receive durable DM alerts.
- Admins resolve reviews with `#nsfw approve|reject <id>` or in bulk with
  `#nsfw approve|reject all`. Approval enqueues the original job first with
  `nsfwOverride`, then marks the row approved. The pin is released on success,
  terminal dead-letter, rejection or expiry.
- Animated GIF/WebP sources are decoded frame-by-frame with sharp. ffmpeg's
  WebP decoder is not used because it rejects some valid files with
  `image data not found`.
- The filter is fail-closed: when enabled, a missing/invalid model, worker
  crash, extraction error or classification error fails the job instead of
  producing an unscreened sticker.
- Startup order matters: `mediaCache.resetRefs()`, then
  `reconcileNsfwPins()` re-acquires pending/active pins, then the media sweep
  runs. The periodic sweep expires stale reviews and releases dead pins before
  trimming the cache.

### Output

- 512×512 by default: images and GIFs use `contain` with a transparent pad;
  videos are center-cropped to a square. No stretching.
- Static images: sharp, `rotate()` for EXIF orientation, WebP quality 80.
- Animated GIF/WebP: sharp with `animated: true`, frames limited by duration and
  `STICKER_MAX_FRAMES`.
- Video: ffmpeg (via `ffmpeg-static`) with square center-crop, fps cap, max
  duration, max frames, libwebp output. Explicit `#audio` uses an animated cover
  generated for the same duration as the extracted audio (up to the audio
  limit), so the cover does not loop while longer audio is still playing.
- If output exceeds `STICKER_MAX_BYTES` (1 MB), up to
  `STICKER_CONVERSION_ATTEMPTS` profiles are tried: lower quality, then lower
  fps, then 384 px on the last attempt.
- ffmpeg runs through `spawn` with an argv array, a hard timeout, `SIGKILL` on
  timeout/abort, and bounded stderr capture. No shell interpolation.
- Every job uses its own temp directory, removed in `finally`.

### Cache and dedup

- Source files: `data/media/sources/<sha256>.<ext>`.
- Sticker outputs:
  `data/media/stickers/<sha256("sticker|v1|sourceSha|dimension|quality")>.webp`.
- `media_cache` records path, size, MIME, ref count and last use.
- If a fresh output exists, the job skips conversion entirely.
- The sweeper deletes rows/files with `ref_count <= 0` older than
  `CACHE_TTL_DAYS`, then trims total size to `CACHE_MAX_BYTES`.

## 9. WhatsApp lifecycle

`WhatsAppService` wraps `whatsapp-web.js`:

- `LocalAuth({ clientId, dataPath: AUTH_DATA_PATH })`.
- `puppeteer: { headless: true, protocolTimeout, args }`. `--no-sandbox` is
  added only when `CHROME_NO_SANDBOX=true`.
- QR mode: the QR is rendered by `qrcode-terminal` to stdout and logged once.
- Pairing mode: if `PAIRING_NUMBER` is set, `pairWithPhoneNumber` is used and
  the emitted `code` is printed with instructions.
- `disconnected`: pause the scheduler, then reconnect with exponential backoff
  plus jitter up to `RECONNECT_MAX_ATTEMPTS`. A reconnect guard prevents loops.
- `auth_failure`: treated as fatal; the process shuts down safely.
- `ready`: resume/start the scheduler.
- `stop()` destroys the browser and is called during graceful shutdown.

Outgoing sends go through `sender.mjs`, which checks readiness, applies a timeout,
retries a limited number of times only for transient errors, and validates file
size before reading it as base64.

## 10. Rights inheritance

`resolveRights` applies **user > group > global**, independently for name and
author:

```
user.sticker_name  ──set──► used
        │ unset
        ▼
group.sticker_name ──set──► used (groups only)
        │ unset
        ▼
member display name (notifyName/pushname) ──available──► used
        │ unavailable
        ▼
bot display name (info.pushname/me.name) ──available──► used for author only
        │ unavailable
        ▼
settings["sticker.default_name"] or DEFAULT_STICKER_NAME
```

- Categories are global (`DEFAULT_STICKER_CATEGORIES`).
- Group rights are only considered in group chats.
- `#rights default` clears the caller's personal rights, falling back to group
  or global values.
- When no user or group override is set, the bot uses the **member's display name**
  (`notifyName`, `notify`, `pushname` from the message) as the default pack name,
  and the **bot's display name** (`info.pushname`, `me.name`) as the default author.
  Both fall back to `.env` values when unavailable.
- Text is NFKC-normalised, control/bidi characters and newlines are collapsed
  to spaces, and the result is capped at `MAX_RIGHTS_LENGTH` code points.

## 11. Onboarding

- The first non-`fromMe` **private** message attempts
  `UPDATE users SET onboarded_at=? WHERE id=? AND onboarded_at IS NULL`, even
  when the message is plain text that the mode policy ignores.
  Only the worker that changed exactly one row enqueues the welcome.
- If that first message is `#help`, the user is marked onboarded but the
  separate welcome job is suppressed; the help reply is the single response.
- Private welcome jobs use priority `-10`, so they never block the user's first
  command or sticker.
- Group welcome is rate-limited by `chats.tryMarkWelcome`, which atomically
  updates `welcome_sent_at` only when the cooldown window has elapsed
  (`WELCOME_COOLDOWN_HOURS`, default 24h). The idempotency key includes the
  cooldown bucket. Group activity does not mark the private onboarding flag.
- The `group_join` event sends the group welcome immediately when the bot
  itself is among the added recipients. The first ordinary group message still
  attempts the welcome as a fallback (for example, if the bot was offline when
  it was added), but the cooldown prevents duplicates.
- `#help` remains available on demand with a 60-second per-user in-memory
  cooldown.

## 12. Shutdown and failure handling

`SIGINT`/`SIGTERM`:

1. Stop claiming new jobs.
2. Wait up to `SHUTDOWN_DEADLINE_MS` for active jobs.
3. Abort remaining jobs with `AbortController`, which kills ffmpeg.
4. Release every remaining `running` job back to `queued` (matching lease owner).
5. Terminate the NSFW classifier worker.
6. Destroy the WhatsApp client and stop HTTP.
7. Checkpoint WAL, close SQLite and exit.

An additional force-exit timer guarantees the process cannot hang forever.

Other handlers:

- `unhandledRejection`: log and continue.
- `uncaughtException`: log, shutdown with exit code 1.
- Job timeout: `JobTimeoutError`, abort signal, retry or dead-letter.
- Dead-letter: log, increment metrics, and enqueue a durable `text` job for
  every `ADMIN_NUMBERS` entry (priority 9). Alerts are delivered when the
  scheduler is running; an alert that dead-letters is not alerted again, so
  there is no recursion. A dead `nsfw_preview` is the exception: it queues its
  text-only fallback once. Enqueue failures are logged and never throw.

## 13. Observability

- **Logs**: pino JSON with `job_id`, `chat_id` (internal id), `state`,
  `duration_ms`, `err`. Phone numbers are redacted by pino and by
  `util/redact.mjs`.
- **`/healthz`**: process liveness, uptime, PID.
- **`/readyz`**: 200 only when SQLite accepts `BEGIN IMMEDIATE`, the WhatsApp
  browser is connected, and (when enabled) the NSFW classifier is ready.
  `checks.nsfw_model_ready` is reported separately.
- **`/metrics`**: job counts by state, process-lifetime counters (started,
  succeeded, retried, deferred, dead), average duration, quota ledger totals,
  media cache size/files, pending NSFW reviews, NSFW readiness, uptime.
  Prometheus text format.

## 14. Security boundaries

- No shell execution with user input; ffmpeg is spawned with an argument array.
- All cached paths are built through `safeJoin`, which rejects traversal.
- File sizes are checked before reading into memory; base64 reads are bounded.
- Secrets and session data live outside git (`.env`, `.wwebjs_auth/`, `data/`).
- The HTTP endpoints expose operational data. Bind to `127.0.0.1` or protect
  them with a reverse proxy/firewall in production.
- `whatsapp-web.js` is an unofficial client. Using it may violate WhatsApp's
  Terms of Service; the operator accepts that risk.
