# Troubleshooting

Start with the structured logs. Production logs are JSON (pino); set
`LOG_PRETTY=true` for readable local output. Every job log includes `job_id`,
`type`, `state`, `duration_ms`, attempts and a redacted error message.

## Audio stickers are not officially supported

This is the most important caveat in the project.

`whatsapp-web.js@1.34.8` exposes only `stickerName`, `stickerAuthor` and
`stickerCategories` in `sendMediaAsSticker`. **It has no official
`stickerAudio` option.** The bot does not pretend otherwise:

- There is no automatic audio processing. The explicit `#audio` (or `#sound`)
  command is the only audio path. Reply to a video or voice note with it, or
  attach the media with the command as a caption.
- With `AUDIO_STICKER_EXPERIMENTAL=true` (default), `#audio` probes internal
  WhatsApp Web modules and uploads the extracted Opus/OGG audio through
  `client.pupPage.evaluate`. It then attaches the uploaded audio reference to the
  sticker message so WhatsApp can render one sound sticker.
- The bridge forces the `WAWebSoundStickerGating` creation/consumption/playback
  checks to `true` when that module exists. This is fragile and can break with
  any WhatsApp Web update.
- If the probe or upload fails, the reason is logged and the user receives a
  clear Arabic error. No sticker and no separate voice note are sent.
- A failed send is treated as uncertain: the job is not retried and no partial
  output is sent, so the user never receives a duplicate or a mismatched pair.
- A single send failure does not permanently disable the bridge; it is probed
  again after a reconnect and on the next `#audio` request.
- The `stickerAudio.duration` field is an integer number of seconds. The bot
  rounds the extracted duration before upload; a fractional value (for example
  `9.4` from a 9.38 s video) can make WhatsApp accept the local message but
  never deliver it (`ack` stays `0`). Video sound stickers use an animated
  512×512 cover that is center-cropped to a square; if the cover is too large,
  the pipeline retries at a lower quality/dimension. Cropping prevents the
  transparent (often rendered as black) letterbox bars that tall or wide videos
  used to get. The animated cover is generated for the same duration as the
  extracted audio (up to the audio limit), so a 9 s audio does not loop a 6 s
  video cover.
- Success is only reported after the outgoing message reaches `ack >= 1` and
  still has its `stickerAudio` metadata. An uncertain send is not retried.

Audio constraints: ≤ 10 s, ≤ 1 MB, Opus/OGG output. ffmpeg can extract the
audio track from common containers/codecs (MP3, WAV, AAC/MP4, OGG, WebM).
A normal video or `#sticker` on a video is an animated sticker **without audio**.
Use `#audio` to request the sound-sticker path.

### Sound sticker plays for some videos but not others

Symptom: the sticker appears and animates, but tapping it shows
"تعذر تشغيل صوت الملصق" (cannot play sticker sound).

This is **not** a client A/B flag. The recipient's WhatsApp downloads the
sticker audio and runs it through its **Kaleidoscope** media classifier before
playback. When the classifier returns a dangerous score the download throws
`InvalidMediaFileType: Kaleidoscope dangerous score 90 for media type audio`,
and the UI shows the "cannot play" toast. The audio file itself is valid and
decrypts correctly — WhatsApp refuses to hand it to the player.

The trigger is a **broken Ogg Opus granule**, not the audio content or bitrate.
Some sources start at a negative timestamp (WhatsApp's own HE-AAC track in
phone-recorded videos often starts at `-0.000042 s`, i.e. `-2` samples at
48 kHz). ffmpeg then writes the first audio data page with granule `47998`
instead of `48000`. Kaleidoscope's strict Ogg Opus validation flags that page
as dangerous (`score 90`, `reason 593`). Sources that start at `0` produce
granule `48000` and play normally — which is why only some videos fail.

The fix lives in `extractAudio` (`src/sticker/audio-sticker.mjs`): the encoder
now runs `aresample=48000:first_pts=0`, so the first sample always sits at
PTS 0 and the first data page granule is exactly `48000`. Verified by running
the same classifier on the generated file: `score 50 / reason 0` (safe)
instead of `score 90 / reason 593` (rejected).

If you ever need to check a file manually, parse the Ogg pages and look at the
granule of the **first page after OpusHead/OpusTags**. It must match the
number of samples in that page; a value two samples short (`47998`) is the
signature of this bug.

To disable the experimental bridge entirely:

```dotenv
AUDIO_STICKER_EXPERIMENTAL=false
```

In that case `#audio` replies that sound stickers are unavailable, while
`#sticker` continues to work normally.

Watch for `embedded sound sticker send failed` and `keeping the bridge enabled
for the next attempt` in logs. Do not document or advertise audio stickers as a
supported WhatsApp feature.

## Startup and configuration

### `Configuration error: ...`

Zod rejected an environment variable. The message names the field. Common causes:

- `NODE_ENV` outside `development|test|production`.
- Non-numeric value for a numeric variable (empty values are **not** allowed for
  numbers; remove or set a real number).
- `CLIENT_ID` contains spaces or unusual characters (letters, digits, `_`, `-`).
- `PAIRING_NUMBER` contains `+`, spaces or dashes (the loader strips non-digits,
  but clean input is safer).
- Boolean values must be `true/false/1/0/yes/no/on/off`.

### Bot exits with `unable to start WhatsApp client`

The client did not emit `ready` within `READY_TIMEOUT_MS` (default 180s).

1. Increase `READY_TIMEOUT_MS` on slow machines/first login.
2. Look for QR/pairing output above the error.
3. Check Chromium is installed and executable.
4. Delete a corrupt session **only as a last resort**:
   stop the bot, move `.wwebjs_auth/` aside, start again and scan.
5. Verify outbound HTTPS to WhatsApp is not blocked.

### QR code is not visible

- QR is written to **stdout**, not the pino logger. In Docker:
  `docker compose logs -f sticker-bot`.
- QR expires quickly. Wait for the refreshed QR or restart.
- Set `PAIRING_NUMBER` to use a pairing code instead.
- If another WhatsApp Web session conflicts, enable linked-device slots or log
  out stale sessions.

### `auth_failure` / session logged out

The session was invalidated (phone logged out, WhatsApp update, corrupt auth
directory). Stop the bot, move `.wwebjs_auth/` aside, restart and re-link. The
old directory can be deleted after a successful login.

### Pairing code never appears

- `PAIRING_NUMBER` must be digits only with country code, e.g. `9665XXXXXXXX`.
- The `code` event is printed to stdout; use container logs.
- Pairing fails if the number already has the maximum linked devices.
- Some accounts/regions cannot use phone-number pairing; fall back to QR.

## Browser / Chromium

### `Could not find Chrome` or `Browser was not found`

Puppeteer's Chrome download may have been skipped (for example in Docker) while
`PUPPETEER_EXECUTABLE_PATH` is unset. Either:

```bash
npx puppeteer browsers install chrome
```

or install system Chromium and set:

```dotenv
PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
```

### Chromium crashes or the page becomes unresponsive

- Ensure `--disable-dev-shm-usage` (built in) and a large `/dev/shm` in Docker
  (`shm_size: "1gb"`).
- Increase `PUPPETEER_PROTOCOL_TIMEOUT_MS` for slow media uploads.
- Reduce `WORKER_CONCURRENCY`; large animated videos are memory-hungry.
- In containers, `CHROME_NO_SANDBOX=true` is often required. Running as a
  non-root user is safer; use the sandbox if your platform supports it.

### Reconnect loop / `reconnect attempts exhausted`

- Backoff is exponential with jitter, capped by `RECONNECT_MAX_MS`, for
  `RECONNECT_MAX_ATTEMPTS` attempts. Exhaustion is fatal.
- `auth_failure` is intentionally **not** retried; re-link the device.
- Check network stability, DNS and WhatsApp Web outages.
- Avoid running two copies of the bot with the same session; they fight over
  the browser/session.

## Media download and conversion

### `Unsupported media type` / `Unable to detect the media type`

- `file-type` reads the real bytes. Renamed files, forwarded view-once media,
  or WhatsApp media that failed to download are rejected.
- The source message may have expired or been deleted before the job ran.
- Ask the user to resend the file; do not raise the size limit blindly.

### `Corrupt media` / `Failed to convert media into a valid sticker`

- The file is truncated or uses an unsupported codec.
- For video, confirm ffmpeg handles it:
  `node_modules/ffmpeg-static/ffmpeg -i broken.mp4`
- The bot already retries with lower quality/fps/dimension up to
  `STICKER_CONVERSION_ATTEMPTS`.
- Static GIF/WebP conversion falls back from sharp to ffmpeg automatically.

### `Invalid color range` / `Invalid color space` during video conversion

FFmpeg 7 rejects H.264/HEVC streams that carry the reserved colour metadata
value (`yuv420p(tv, reserved, ...)`), which is common in WhatsApp-exported
videos. The bot rewrites that metadata losslessly with the `h264_metadata` or
`hevc_metadata` bitstream filter and retries, so no user action is needed. If
you see this on an even newer codec, extract a frame manually:

```bash
node_modules/ffmpeg-static/ffmpeg -i broken.mp4 -frames:v 1 frame.jpg
```

### `The video has no audio track`

`#audio` only works on videos with a real audio stream. A silent video or a GIF
cannot produce a sound sticker; the bot now replies with a clear Arabic notice
instead of leaving a dead-letter job. Use `#sticker` for a normal animated
sticker.

### `Media exceeds the configured input size limit`

Default 100 MB (`MAX_INPUT_MB`). WhatsApp itself may reject larger files. Raise
the limit only with enough RAM/disk, and remember output is still capped at
`STICKER_MAX_BYTES` (1 MB).

### Sticker output is too large

Increase conversion attempts or lower `STICKER_QUALITY`, `STICKER_FPS`,
`STICKER_MAX_DURATION_SEC` or `STICKER_MAX_FRAMES`. Long, high-fps videos are
the usual cause.

### `ffmpeg timed out`

Raise `FFMPEG_TIMEOUT_MS`, lower `WORKER_CONCURRENCY`, or reduce video length.
A timed-out ffmpeg process is killed with `SIGKILL` and the temp file is removed.

### Windows: `EBUSY` during cache cleanup

libvips can hold file handles briefly. This project disables sharp's file cache
(`sharp.cache({ files: 0, ... })`) and uses best-effort cleanup. If it still
happens:

- Stop the bot before deleting `data/media/` manually.
- Exclude the project directory from aggressive antivirus real-time scanning.
- Retry; the sweeper is idempotent and will remove leftovers next run.

## NSFW filter

### Startup exits with `failed to initialize the NSFW filter`

The filter is fail-closed. The log line includes the actual reason:

- **`NSFW model not found`** — place
  `models/nsfw/nsfw_image_detection_26_quantized_model.onnx` in the project or
  set `NSFW_MODEL_PATH`. See `models/nsfw/README.md`.
- **`Git LFS pointer` / `too small`** — the file is not the real weights.
  Restore it from git (`git checkout -- models/nsfw/nsfw_image_detection_26_quantized_model.onnx`)
  or download it from Hugging Face after accepting the gate.
- **`NSFW labels file`** — `labels.json` is missing, invalid JSON, or does not
  contain exactly one `"nsfw"` label. The 2026 model is
  `{ "0": "nsfw", "1": "normal" }`.
- **`NSFW model failed to load`** — corrupted ONNX file, unsupported opset, or a
  missing `onnxruntime-node` native binary. Reinstall with `npm ci` and check
  the package's platform support.

To intentionally run without screening, set `NSFW_FILTER_ENABLED=false`. The
startup log will warn that media is unscreened.

### `/readyz` returns 503 with `nsfw_model_ready: false`

The classifier worker crashed or is still starting. Startup model loading is
fatal; a runtime worker crash keeps the process alive but screening is
unavailable. Check for `NSFW classifier worker error` and restart. `#nsfw`
reviews already stored in SQLite survive a restart.

### Every safe image is blocked

The label order is probably wrong. The 2026 model uses index 0 for `nsfw` and
index 1 for `normal`; the legacy model uses the opposite. Do not swap the labels
without checking the model card. The startup log prints `nsfw_index`, and the
real-model test asserts `service.nsfwIndex === 0`.

### A legitimate image is held

This is a false positive. A global admin can approve it with
`#nsfw approve <id>` (the id is in the DM and in `#nsfw list`). The override
applies only to that source. If this happens often, raise `NSFW_THRESHOLD`
(closer to 1.0) or retrain/replace the model.

### A review is missing from `#nsfw list`

- It expired after `NSFW_REVIEW_TTL_HOURS` and its source was released.
- It was already approved/rejected. `#nsfw list` shows only pending reviews.
- The 8-character prefix matched more than one review; use the full id.

### Video checks are slow or time out

Lower `NSFW_VIDEO_MAX_FRAMES` (less coverage) or raise
`NSFW_FFMPEG_TIMEOUT_MS` / `JOB_TIMEOUT_MS`. A timed-out extraction fails the
job; no unscreened sticker is sent.


### Jobs stay `queued`

- Check `/readyz`. If WhatsApp is disconnected, the scheduler is paused by
  design.
- Check `available_at`; rate-limited/quota-deferred jobs wait.
- Check `MAX_INFLIGHT_PER_USER` and whether one user has occupied all workers.
- Check `WORKER_CONCURRENCY`; `0` means auto, not zero workers.

### Jobs stay `running` after a crash

The next startup force-expires all leases and sweeps them back to `queued`
(``attempts + 1``) or `dead`. If this does not happen, verify the process is
using the same `DB_PATH` and that the clock is correct.

### `WhatsApp sendText timed out after 60000ms`

This used to happen when WhatsApp emitted a synthetic sender such as `0@c.us`
and the bot tried to send it a welcome. The router and the queue now reject
invalid WhatsApp ids before any job is created. If it still appears:

- Check the `chat_wa_id` in the job payload; it should be a real
  `...@c.us`, `...@lid` or `...@g.us` id.
- An old text job for `0@c.us` may remain in the database; it will be dropped
  without a retry.
- If a valid chat hangs, restart WhatsApp Web or the container; a wedged page
  can make every `sendText` time out.

### Jobs become `dead`

Inspect:

```bash
sqlite3 data/bot.sqlite \
  "SELECT id, type, attempts, last_error, finished_at FROM jobs WHERE state='dead' ORDER BY finished_at DESC LIMIT 10;"
```

Common reasons: expired source message, corrupt media, permanent quota/rate
deferral limit, exhausted transient retries, stale source file.
`ADMIN_NUMBERS` receive a durable DM job for each dead job once the scheduler
is running (priority 9). Alert jobs are flagged so a failed alert does not
create another alert.

### `database is locked` / `SQLITE_BUSY`

- There must be only one bot process per database.
- `busy_timeout` is 5000 ms; very slow disks can still time out.
- Ensure `data/` is on a local filesystem, not a flaky network share.
- Do not run `VACUUM` or external write-heavy scripts while the bot is busy.

### Duplicate stickers or messages

Expected only in rare crash windows. Check:

- Is the same message being delivered twice with different message IDs? Then
  dedup cannot merge it; the SHA-based output cache still avoids re-conversion.
- Is `DB_PATH` stable across restarts? If the database was deleted, idempotency
  history is gone.
- Are two processes running against different databases but the same WhatsApp
  session? Stop the extra process.

## Quota and rate limits

### `Daily quota exceeded` / quota seems wrong

- It is a **rolling 24-hour** total of `reserved + consumed` ledger rows whose
  `expires_at` is still in the future.
- A reservation is made at conversion start; failed/converted-but-unsent jobs
  release it. A successful send consumes it.
- Users who hit the quota get a retry time based on the oldest expiring row.
- To inspect a user:

  ```bash
  sqlite3 data/bot.sqlite \
    "SELECT user_id, reserved, consumed, created_at, expires_at FROM quota_ledger WHERE expires_at > strftime('%s','now')*1000;"
  ```

- Change the default with `DEFAULT_DAILY_QUOTA`, or the runtime setting
  `quota.daily_limit` in the `settings` table.
- Global admins (`ADMIN_NUMBERS`) are always exempt from the daily quota and
  do not create ledger rows.

### Users see «الطلبات سريعة جدًا»

At least one of the user/group/global token buckets is empty. The bucket waits
are in the `job deferred` log (`reason: rate_limited`). Tune:

```dotenv
RL_USER_PER_MIN=20
RL_USER_BURST=10
RL_GROUP_PER_MIN=60
RL_GROUP_BURST=30
RL_GLOBAL_PER_MIN=300
RL_GLOBAL_BURST=120
```

Automatic duplicate media within `RL_COOLDOWN_SECONDS` is silently skipped by
design; explicit `#sticker` is not affected.

## Commands

### Command has no effect

- Commands are English-only and only the documented names/aliases are parsed
  (`#sticker`, `sticker`, `s`; other commands have no aliases).
- Commands work in all modes, including `OFF`.
- A command from a non-admin that requires admin rights returns an Arabic
  permission message.
- Rate limiting can suppress a command and send a notice.
- `#stats` works only in DM and only for `ADMIN_NUMBERS`.

### Global admin is not recognised

- `ADMIN_NUMBERS` must contain the phone number in international format with
  digits only (for example `966553556010`, not `+966 55 355 6010`).
- WhatsApp may send direct messages with a LID (`...@lid`) instead of the phone
  number. The bot resolves the LID to the configured phone automatically through
  `getContactLidAndPhone`, using the message's `senderPn` when available, and
  caches the result. Hints that are not in `ADMIN_NUMBERS` (for example the
  recipient's own phone number) are ignored, and the LID directory is used
  instead.
- The first command after startup may take a moment while that lookup runs. If
  the lookup fails, the check fails closed; retry once, then restart the bot.
- Confirm the resolved command was accepted in the logs: an admin command is
  logged as `command processed`; a rejected one logs
  `Global admin rights required` with `user_wa_id` and a masked
  `resolved_number`. If `resolved_number` is missing or belongs to the bot,
  recheck `ADMIN_NUMBERS` and the startup line `admin identity directory warmed`.

### Group admin is not recognised

- WhatsApp group metadata must still list the sender as admin.
- The group owner is also treated as admin.
- Add the number to `ADMIN_NUMBERS` as a global fallback.
- If `getChatById` fails transiently, admin checks fail closed; retry.

### Media is ignored

The bot is command-only. Plain media and plain captions are intentionally
ignored; send `#sticker` or `#audio` with the media, or reply to it with the
command. There is no automatic mode to enable.

### Welcome not received

- A private welcome is sent once per user on the first private message of any
  type, even plain text. Check `users.onboarded_at`.
- If the first private message is `#help`, the welcome is intentionally
  suppressed so only one message is sent.
- The welcome job has priority `-10`; it will be delivered after current work.
- Group welcome requires `WELCOME_IN_GROUPS=true` and respects
  `WELCOME_COOLDOWN_HOURS`; check `chats.welcome_sent_at`.
- `#help` has its own 60-second cooldown.

### Rights look wrong

Effective rights are **user > member display name > bot display name > global**,
independently for name and author. `#rights` shows the source. `#rights default`
clears only that user's personal rights; it never affects anyone else.

## HTTP, readiness and metrics

### `/readyz` returns 503

```json
{"status":"not_ready","checks":{"database_writable":false,"whatsapp_connected":false,"nsfw_model_ready":true}}
```

- `database_writable=false`: disk full, read-only mount, wrong permissions, or
  another process holding an exclusive lock.
- `whatsapp_connected=false`: still initialising, disconnected, or browser
  crashed. Check logs and QR state.
- `nsfw_model_ready=false`: the classifier worker is not ready. See the NSFW
  filter section above.

### Docker health check fails on first boot

The first login can exceed the default start period. The image already uses
`start_period=180s`; increase it if needed, and do not route traffic based on
readiness before linking the device.

### Port already in use

Change `HTTP_PORT` (and the Compose port mapping) or disable HTTP with
`ENABLE_HTTP=false`. Do not run two instances on the same port.

## Native dependencies

### `better-sqlite3` fails to build

- Use Node 24 LTS (or Node 22); very new/old Node versions may lack prebuilds.
- Install build tools: Debian `python3 make g++`, macOS Xcode CLT, Windows
  Visual Studio Build Tools + Python.
- Then remove `node_modules` and run `npm ci` again.
- Docker build already installs the toolchain in the deps stage.

### `sharp` install/download failure

`sharp@0.35.6` ships prebuilt binaries. If your platform/arch has no prebuild,
install libvips and rebuild. Ensure the process can write to its temp directory.

### `ffmpeg-static` binary missing

Reinstall without ignoring install scripts (`npm ci`, not
`npm ci --ignore-scripts`). The binary is referenced directly through
`node:child_process.spawn`.

## The public bot number changed

The public number is not permanent. WhatsApp may restrict or ban unofficial
clients, and the operator may need to move the bot to a new account.

- The current number is shown on the landing page and in the README.
- The WhatsApp group is the fastest place to announce a new number.
- If a saved number stops working, check the landing page/group before assuming
  the bot is down.
- When changing the number, update `site/index.html`, `README.md`, and any
  deployment notes. Keep the old number visible as "inactive" for a short time
  if users may still have it saved.

## Logs, privacy and debugging

- Set `LOG_LEVEL=debug` temporarily for claim/sweep/command decisions.
- Phone numbers are redacted when `REDACT_PHONES=true`; do not disable it in
  production.
- Never paste `.env`, QR images, session files, or full `AUTH_DATA_PATH`
  contents into issues.
- Useful commands:

  ```bash
  # queue snapshot
  sqlite3 data/bot.sqlite "SELECT state, COUNT(*) FROM jobs GROUP BY state;"
  # recent errors
  sqlite3 data/bot.sqlite "SELECT type, attempts, last_error FROM jobs WHERE last_error IS NOT NULL ORDER BY created_at DESC LIMIT 20;"
  # integrity
  sqlite3 data/bot.sqlite "PRAGMA integrity_check;"
  # cache
  sqlite3 data/bot.sqlite "SELECT COUNT(*), SUM(bytes) FROM media_cache;"
  ```

## Reset procedures

### Reset only caches (safe)

Stop the bot, delete `data/media/` and `data/tmp/`, keep `bot.sqlite`, restart.
The bot recreates directories and rows are cleaned by the next sweep.

### Reset the database (destructive)

Stop the bot, back up, remove `data/bot.sqlite*`, start. All users, chats,
rights, quotas and jobs are lost; the WhatsApp session is preserved.

### Reset the WhatsApp session (keeps the database)

Stop the bot, move `.wwebjs_auth/` aside, start, scan the new QR. Old jobs may
fail if their source messages are no longer downloadable; they will retry and
eventually dead-letter.
