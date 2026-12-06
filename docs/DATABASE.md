# Database

SQLite (via `better-sqlite3`) is the only durable state store. Default file:
`./data/bot.sqlite` (`DB_PATH` overrides it). Migrations live in
`src/db/migrations/` and are applied by `npm run migrate` or automatically at
startup.

## Connection pragmas

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;
PRAGMA temp_store = MEMORY;
PRAGMA wal_autocheckpoint = 1000;
```

- WAL allows readers while a writer is active. There is still only **one bot
  process**; WAL is not a licence to run two WhatsApp clients.
- `busy_timeout` handles short lock contention.
- All mutation transactions use `BEGIN IMMEDIATE` so a read-then-write race
  cannot interleave with another writer.
- Prepared statements are compiled once per repository instance.

## Schema

### `schema_migrations`

| Column | Type | Notes |
|---|---|---|
| `name` | TEXT PK | Migration filename, e.g. `001_init.sql` |
| `applied_at` | INTEGER | Unix ms |

The migration runner executes each unseen file and records it in the same
immediate transaction.

### `users`

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | Internal id (`usr_...`) |
| `wa_id` | TEXT UNIQUE | WhatsApp id, e.g. `9665...@c.us` |
| `first_seen_at` | INTEGER | Unix ms |
| `onboarded_at` | INTEGER NULL | Set atomically once |
| `sticker_name` | TEXT NULL | Personal name override |
| `sticker_author` | TEXT NULL | Personal author override |
| `is_blocked` | INTEGER | 0/1; blocked users are not routed or scheduled |
| `created_at`, `updated_at` | INTEGER | Unix ms |

### `chats`

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | Internal id (`cht_...`) |
| `wa_id` | TEXT UNIQUE | `...@c.us` or `...@g.us` |
| `type` | TEXT | `private` or `group` |
| `mode` | TEXT | Legacy NOT NULL column; always `COMMAND_ONLY` (the bot is command-only) |
| `sticker_name`, `sticker_author` | TEXT NULL | Legacy group-rights columns; no longer written or read |
| `welcome_sent_at` | INTEGER NULL | Last group welcome timestamp |
| `created_at`, `updated_at` | INTEGER | Unix ms |

### `jobs`

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `job_...` |
| `idempotency_key` | TEXT UNIQUE | SHA-256 of the logical key |
| `chat_id` | TEXT FK → chats | `ON DELETE CASCADE` |
| `user_id` | TEXT FK → users | `ON DELETE CASCADE` |
| `type` | TEXT | `text`, `ingest`, `sticker`, `audio_sticker` |
| `payload_json` | TEXT | Type-specific JSON (see below) |
| `state` | TEXT | `queued`, `running`, `succeeded`, `failed`, `retrying`, `dead` |
| `priority` | INTEGER | Higher runs first; aged by waiting time |
| `attempts` | INTEGER | Incremented on retry/lease recovery/dead |
| `max_attempts` | INTEGER | Snapshot of `MAX_ATTEMPTS` at enqueue |
| `lease_owner` | TEXT NULL | `hostname:pid:nanoid:workerIndex` |
| `lease_expires_at` | INTEGER NULL | Unix ms |
| `heartbeat_at` | INTEGER NULL | Unix ms |
| `available_at` | INTEGER | Earliest claim time |
| `created_at`, `started_at`, `finished_at` | INTEGER | Unix ms |
| `last_error` | TEXT NULL | Truncated to 2000 chars |
| `result_json` | TEXT NULL | Job result for diagnostics |

Indexes:

- `(state, available_at)` – claim and sweeper scans.
- `(user_id, state)` – per-user in-flight fairness.
- `(lease_expires_at)` – expired-lease scans.
- `(chat_id, state)` – per-chat inspection.
- `(created_at)` – age/retention.

Payload shapes:

```jsonc
// text
{ "text": "...", "quotedMessageId": "..." }

// ingest
{
  "sourceMessageId": "...", "requestMessageId": "...",
  "kind": "visual" | "audio", "automatic": true,
  "skipRateLimit": false, "chatWaId": "...", "userWaId": "...",
  "quotedMessageId": "...", "deferrals": 0
}

// sticker / audio_sticker
{
  "sourceSha256": "...", "sourceMime": "...", "sourceBytes": 123,
  "chatWaId": "...", "userWaId": "...",
  "requestMessageId": "...", "quotedMessageId": "...",
  "skipRateLimit": false, "automatic": true, "deferrals": 0
}
```

### `quota_ledger`

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `qta_...` |
| `user_id` | TEXT FK → users | `ON DELETE CASCADE` |
| `job_id` | TEXT UNIQUE | Sticker/audio job that owns the reservation |
| `reserved` | INTEGER 0/1 | 1 while the job is running |
| `consumed` | INTEGER 0/1 | 1 after a successful send |
| `created_at` | INTEGER | Reservation time |
| `expires_at` | INTEGER | `created_at + QUOTA_WINDOW_HOURS` |

Indexes: `(user_id, expires_at)`, `(expires_at)`.

Usage for a user is `SUM(reserved + consumed)` over rows with
`expires_at > now`. Each reservation is a sliding 24-hour window anchored at its
creation time, so old usage drops out continuously. Expired rows are deleted
periodically.

### `rate_buckets`

| Column | Type | Notes |
|---|---|---|
| `scope` | TEXT | `user`, `group`, `global` |
| `key` | TEXT | user id, group/private id, or `global` |
| `tokens` | REAL | Current token count |
| `updated_at` | INTEGER | Last refill timestamp |

Primary key `(scope, key)`. Refill is continuous:
`tokens = min(burst, tokens + elapsed_ms * perMinute / 60000)`. All three
buckets are evaluated in one immediate transaction; a rejection writes back
refilled values but consumes nothing.

### `notice_budget`

Created by `003_notice_budget.sql`. Caps repeated user/admin notices.

| Column | Type | Notes |
|---|---|---|
| `user_id` | TEXT | Internal user id, or `__dead_letter_admin__` for admin alerts |
| `kind` | TEXT | `quota`, `rate`, `error`, `admin-dead` |
| `window_start` | INTEGER | Unix ms when the current window started |
| `sent` | INTEGER | Notices sent inside the window |

Primary key `(user_id, kind)`. `claim()` is an immediate transaction: it resets
an expired window, rejects once `sent >= max`, and otherwise increments. This is
what guarantees that a user who keeps sending after exhausting their quota sees
at most three notices, not one per message.

### `media_cache`

| Column | Type | Notes |
|---|---|---|
| `sha256` | TEXT PK | Source hash or deterministic output key |
| `path` | TEXT | Absolute file path |
| `bytes` | INTEGER | File size |
| `mime` | TEXT | Detected/produced MIME |
| `ref_count` | INTEGER | In-process acquisitions; reset to 0 at boot |
| `created_at`, `last_used_at` | INTEGER | Unix ms |

Index: `(last_used_at)`.

Keys are either the raw source SHA-256 or
`SHA-256("sticker|v7|<sourceSha>|<dimension>|<quality>|...")` for outputs
(`v8` for explicit static output).
`ref_count` prevents the sweeper from deleting a file being used by an active
job. Because counts are process-local, startup resets them to zero.

### `nsfw_reviews`

Created by `002_nsfw_reviews.sql`.

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `nsfw_...` |
| `short_id` | TEXT UNIQUE | 8 hex characters shown to admins |
| `job_id` | TEXT NULL | Original sticker/audio job |
| `job_type` | TEXT | `sticker` or `audio_sticker` |
| `chat_id`, `user_id` | TEXT | Internal ids; cascade on chat/user deletion |
| `chat_wa_id`, `user_wa_id` | TEXT | WhatsApp ids used by admin actions |
| `request_message_id` | TEXT NULL | Original request message |
| `source_sha256` | TEXT | Media-cache key of the held source |
| `source_mime` | TEXT | Detected source MIME |
| `source_kind` | TEXT NULL | `visual`, `audio`, `video_audio` |
| `score` | REAL | Maximum NSFW probability across sampled frames |
| `frames` | INTEGER | Number of frames inspected |
| `payload_json` | TEXT | Original job payload, re-used on approval |
| `status` | TEXT | `pending`, `approved`, `rejected`, `expired` |
| `pin_held` | INTEGER | 1 while this row owns one media-cache reference |
| `approved_job_id` | TEXT NULL | Job created by approval |
| `created_at`, `resolved_at` | INTEGER | Unix ms |
| `resolved_by` | TEXT NULL | Acting global-admin user id |
| `note` | TEXT NULL | Resolution/expiry reason |

Indexes: `(status, created_at)`, `(pin_held)`, `(source_sha256)`, and a partial
unique index on `(job_id, source_sha256)` where `status = 'pending'`. The
partial index makes a retried job reuse its pending review instead of creating a
second pin and a second admin alert.

A pending review holds an extra `media_cache` reference. At startup,
`reconcileNsfwPins()` re-acquires pins after `resetRefs()`. A review is released
when it is approved and its new job succeeds or dead-letters, or when it is
rejected/expired. Resolved rows are retained as review history; the audit log
records the corresponding `nsfw.*` actions.

### `settings`

| Column | Type | Notes |
|---|---|---|
| `key` | TEXT PK | Setting name |
| `value` | TEXT | String value |
| `updated_at` | INTEGER | Unix ms |

Defined keys in the code:

- `sticker.default_name`
- `sticker.default_author`
- `quota.daily_limit`
- `welcome.enabled` (reserved)

These take precedence over the corresponding environment defaults.

### `audit_log`

| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `aud_...` |
| `actor_id` | TEXT NULL | Internal user id |
| `action` | TEXT | e.g. `nsfw.approve`, `settings.rights` |
| `target` | TEXT NULL | Chat id |
| `detail_json` | TEXT NULL | JSON details |
| `created_at` | INTEGER | Unix ms |

Indexes: `(created_at)`, `(actor_id, created_at)`.

## Transaction map

| Operation | Guarantee |
|---|---|
| Enqueue | `INSERT OR IGNORE` + select in one immediate transaction; duplicate keys return the existing job |
| Claim | Candidate select + `running` update in one immediate transaction; SQLite serialises claims |
| Heartbeat | Conditional update on `id + lease_owner + state` |
| Complete | Conditional update on `id + lease_owner` (or a null owner after recovery) |
| Retry/dead/release | Conditional lease-owner checks |
| Sweep | Scan + per-job recovery updates in one immediate transaction |
| Quota reserve | Sum + insert in one immediate transaction |
| Rate limit | Refill + evaluate all buckets + write-back/consume in one immediate transaction |
| Onboarding | Conditional `UPDATE ... WHERE onboarded_at IS NULL` |
| Group welcome | Conditional `UPDATE ... WHERE welcome_sent_at IS NULL OR <= cutoff` |
| NSFW review create | Media pin `acquire` + `INSERT`; on failure the pin is released |
| NSFW approval | Original job is enqueued first, then the review is marked approved |
| NSFW reject/expire | Status update + pin release; the release is idempotent |
| Rights changes | Update + audit insert are executed as separate statements; each write is atomic |

## Retention and maintenance

At startup and every `CACHE_SWEEP_INTERVAL_MS`:

- Delete media-cache rows/files with `ref_count <= 0` and
  `last_used_at < now - CACHE_TTL_DAYS`.
- If total cache bytes exceed `CACHE_MAX_BYTES`, delete the oldest eligible
  entries until under the cap.
- Delete `quota_ledger` rows whose `expires_at < now`.
- Delete `succeeded`/`dead` jobs finished more than 7 days ago.
- Expire pending `nsfw_reviews` older than `NSFW_REVIEW_TTL_HOURS`, release
  their media pin, and release pins whose approved job is finished/missing.

At startup and every `SWEEP_INTERVAL_MS`, expired running leases are recovered.
Rate-limit buckets are tiny and are left in place; they self-refill.

## Backup

Use SQLite's online backup rather than copying a live WAL database:

```bash
# With the bot stopped (simplest and safest):
cp data/bot.sqlite data/bot.sqlite.backup

# Online backup with sqlite3 available:
sqlite3 data/bot.sqlite ".backup 'data/bot.sqlite.backup'"

# Or produce a compact logical copy (bot must be able to open the DB):
sqlite3 data/bot.sqlite "VACUUM INTO 'data/bot.sqlite.compact'"
```

Also back up `AUTH_DATA_PATH` (`.wwebjs_auth/`) if you want to avoid scanning a
new QR code, and `data/media/` only if you need warm caches. Treat all of them
as secrets.

Restore while the bot is stopped, then verify:

```bash
sqlite3 data/bot.sqlite "PRAGMA integrity_check;"
npm start
```

## Inspecting state

```bash
sqlite3 data/bot.sqlite "SELECT state, COUNT(*) FROM jobs GROUP BY state;"
sqlite3 data/bot.sqlite "SELECT type, state, attempts, last_error FROM jobs WHERE state='dead' LIMIT 10;"
sqlite3 data/bot.sqlite "SELECT * FROM quota_ledger WHERE expires_at > strftime('%s','now')*1000 LIMIT 10;"
sqlite3 data/bot.sqlite "SELECT scope, key, tokens FROM rate_buckets;"
```

Timestamps are Unix milliseconds.
