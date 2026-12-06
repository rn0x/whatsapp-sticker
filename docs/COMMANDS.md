# Commands

> Automatic media conversion is **disabled by default**
> (`ENABLE_AUTO_MEDIA=false`). Media is only converted when the user sends
> `#sticker` or `#audio`, in private chats and groups alike.

Commands are **English-only**. The bot's replies, welcome text and errors are
**Arabic**. Command names are case-insensitive and must start with `#`; a
plain `audio` or `sticker` is ordinary text/caption, not a command. Surrounding
whitespace is ignored. Only the aliases listed here are recognised; other text is
treated as ordinary chat.

```
#sticker
#audio
#name <text>
#author <text>
#rights
#rights default
#group name <text>
#group author <text>
#mode off | auto | mention | command
#status
#help
#stats
#nsfw list | preview <id> | approve <id|all> | reject <id|all> | help
```

## Permissions at a glance

| Command | Private chat | Group member | Group admin | Global admin |
|---|---|---|---|---|
| `#sticker` / `#s` | ✅ | ✅ | ✅ | ✅ |
| `#audio` / `#sound` | ✅ | ✅ | ✅ | ✅ |
| `#name`, `#author` | ✅ | ✅ (own rights) | ✅ (own rights) | ✅ |
| `#rights`, `#rights default` | ✅ | ✅ | ✅ | ✅ |
| `#group name`, `#group author` | ❌ | ❌ | ✅ | ✅ |
| `#mode` | ❌ | ❌ | ✅ | ✅ |
| `#status` | ✅ | ✅ | ✅ | ✅ |
| `#help` | ✅ | ✅ | ✅ | ✅ |
| `#stats` | ✅ DM only | ❌ | ❌ | ✅ |
| `#nsfw` | ✅ DM only | ❌ | ❌ | ✅ |

- **Global admins** are the phone numbers in `ADMIN_NUMBERS` (digits only,
  country code included). WhatsApp LID IDs (`...@lid`) are resolved to the
  configured phone automatically, so the same number works even when WhatsApp
  hides the phone behind a LID.
- **Group admins** are resolved from WhatsApp group metadata
  (`isAdmin`/`isSuperAdmin`), with the group owner also treated as admin.
- Permission failures produce an Arabic message and are logged. They are not
  retried.

## Command details

### `#sticker` (aliases: `sticker`, `s`)

Converts the attached media in the current message, or the message you replied
to. An explicit command is the only way to convert in `COMMAND_ONLY` groups.

Accepted inputs: image (JPEG/PNG/WebP/AVIF/BMP/TIFF), GIF, video, or an audio
message (routed to the automatic audio-sticker path; use `#audio` to request it
explicitly even when automatic processing is disabled).

Examples:

```
(reply to a photo) #sticker
(attach a GIF with caption) s
#sticker
```

With no usable media it replies with usage instructions and does not enqueue
anything. When media is found, an `ingest` job is queued. The explicit command
passes the router rate limiter once and bypasses the automatic-media cooldown.

A normal video or `#sticker` on a video produces an animated WebP sticker
**without audio**. Use `#audio` when the sound should be preserved.

### `#audio` (alias: `#sound`)

Requests an audio sticker on demand. It accepts a video or a voice/audio
message, either attached to the command message or quoted in a reply.

```
(reply to a video with sound) #audio
(attach a voice note with caption) audio
(reply to a voice note) sound
```

`whatsapp-web.js@1.34.8` has no official `stickerAudio` option, so the bot uses
an experimental internal WhatsApp Web bridge when available. `#audio` uploads
the extracted Opus/OGG audio and attaches it to an animated sticker cover in a
single message. The cover is center-cropped to a square and generated for the
same duration as the extracted audio (up to the audio limit), so it does not
loop while the audio is still playing. There is **no** sticker-plus-voice-note
fallback:

| Input | Result |
|---|---|
| video | one animated sticker with embedded sound |
| voice/audio message | one generated cover sticker with embedded sound |
| image, GIF, or existing sticker | Arabic explanation that it has no audio |

If the bridge is unavailable or the send fails, the bot replies with a clear
Arabic error and sends neither a sticker nor a voice note. An uncertain send is
not retried, so the user never receives a duplicate. A transient failure does
not permanently disable the bridge; it is re-probed on reconnect and on the
next attempt.

The explicit command works even when `ENABLE_AUDIO_STICKERS=false`; that flag
only controls automatic handling of incoming audio messages.
`AUDIO_STICKER_EXPERIMENTAL=true` (default) enables the bridge attempt; set it
to `false` to disable it, in which case `#audio` replies that sound stickers are
unavailable. The bridge is not an official API and may break after a WhatsApp
Web update. The output is still subject to quota and the normal job pipeline.

### `#name <text>`

Sets **your personal** sticker pack name. The value is sanitised: control/bidi
characters and line breaks are removed, whitespace is collapsed, and the result
is capped at `MAX_RIGHTS_LENGTH` (64 by default). Empty/invalid input is
rejected.

```
#name My Meme Pack
```

### `#author <text>`

Sets **your personal** author metadata. Same validation rules as `#name`.

```
#author Ahmed
```

### `#rights`

Shows the effective name and author, their source (`personal` / `group` /
`global`), the categories, and the current global defaults.

### `#rights default`

Clears your personal name and author. The next sticker falls back to group
rights (in a group) or global defaults. It does **not** clear group rights; use
`#group` for that.

### `#group name <text>` / `#group author <text>`

Group-admin only. Sets the group-level fallback used by members who have not set
personal rights. Both changes are written to `audit_log`.

```
#group name Team Stickers
#group author Team Admins
```

### `#mode <value>`

Group-admin only. Changes the group mode immediately in `chats.mode` and writes
an audit entry. No restart is needed.

| Input | Stored mode | Behaviour |
|---|---|---|
| `off` | `OFF` | No automatic media conversion. Commands still work so an admin can recover the group. |
| `auto` | `AUTO` | Every image/video/GIF/audio message is processed, subject to rate limits and cooldown. |
| `mention` | `MENTION_ONLY` | Media is processed only when the bot is mentioned or you reply to a bot message. |
| `command` | `COMMAND_ONLY` | Media is only converted with `#sticker`. |

Unknown values return usage help. Aliases `mention_only` and `command_only` are
accepted internally but the documented forms are the four above.

### `#status`

Shows:

- your rolling 24-hour quota (`used / limit`, remaining),
- the number of your jobs currently running,
- queued/running/retrying/succeeded/dead counts,
- the group mode in group chats.

### `#help`

Re-sends the Arabic welcome/help text. If it is the first private interaction,
the separate welcome job is suppressed so exactly one message is sent. A
per-user in-memory cooldown of 60 seconds prevents spam on later calls; a
just-queued welcome also starts this cooldown so an immediate `#help` cannot
duplicate it.

### `#stats`

Global-admin only and **direct messages only**. Returns user/chat counts, queue
states, success/dead totals, quota ledger totals, media-cache size, pending NSFW
reviews, uptime, version and the five most recent dead jobs. In a group it
replies that the command must be used in DM.

### `#nsfw`

Global-admin only and **direct messages only**. Manages the NSFW review queue
created by the local classifier. See `docs/NSFW_FILTER.md` for the full design.

```
#nsfw list
#nsfw preview 1a2b3c4d
#nsfw approve 1a2b3c4d
#nsfw reject 1a2b3c4d
#nsfw approve all
#nsfw reject all
#nsfw help
```

- `list` shows up to 10 pending reviews: 8-character id, media kind, score, age
  and requester WhatsApp id.
- `preview <id>` re-sends the held image or video with the review caption. Use it
  for reviews created before media previews existed, or if the preview message
  was lost.
- `approve <id>` re-enqueues the original sticker/audio job with
  `nsfwOverride`, so the classifier is bypassed exactly once. The source pin is
  released when that job succeeds or dead-letters.
- `reject <id>` drops the held source, releases its pin, and sends a neutral
  rejection notice to the requester in private chats.
- `approve all` / `reject all` process up to 50 pending reviews in one command
  and report how many succeeded, failed or remain.
- Alert captions render `approve`/`reject` commands as inline code (backticks) so
  they can be copied with one tap.
- Ids are unique 8-character hex strings. A short prefix is accepted when it
  matches exactly one pending review; ambiguous prefixes are rejected.
- Pending reviews expire after `NSFW_REVIEW_TTL_HOURS` (24h default). An
  expired source cannot be approved later.

When a source is blocked, the requester receives:

```
🛑 تم إيقاف هذا المحتوى للمراجعة، ولن يتم إنشاء الملصق الآن. سيراجعه مشرف البوت.
```

The admin alert attaches the held image or video itself, with the review id and
ready-to-copy approve/reject commands as its caption, so the admin can see what
they are deciding on. If WhatsApp cannot send the preview, the bot falls back to
a text-only alert that says the preview could not be attached.

## Modes and implicit behaviour

Default modes:

- Private chats: `AUTO` (`DEFAULT_PRIVATE_MODE`)
- Groups: `COMMAND_ONLY` (`DEFAULT_GROUP_MODE`)

Mode policy for **media**:

| Mode | Private | Group |
|---|---|---|
| `AUTO` | process automatically | process automatically |
| `COMMAND_ONLY` | only `#sticker` / `#audio` | only `#sticker` / `#audio` |
| `MENTION_ONLY` | only `#sticker` / `#audio` | process when mentioned or replying to the bot |
| `OFF` | only `#sticker` / `#audio` | only `#sticker` / `#audio` |

Explicit commands are processed in **every** mode, including `OFF`. This is a
deliberate recovery path: a group that was switched off can always be restored
with `#mode auto`.

Automatic processing is also subject to the rolling quota, the three token
buckets and the short duplicate-media cooldown. When a limit rejects automatic
media, the job is deferred rather than dropped; the user is not spammed.

## Onboarding

The first **private** message from a new user triggers a one-time welcome,
including plain text that the mode policy would otherwise ignore. If that first
message is `#help`, only the help reply is sent: the user is marked as onboarded
but the separate welcome job is suppressed, because both texts are identical.
`#help` remains available on demand with a 60-second per-user cooldown.

In groups, one welcome is sent per group per `WELCOME_COOLDOWN_HOURS` (24h
default) when `WELCOME_IN_GROUPS=true`. The welcome is a low-priority durable
job, so it never blocks the first command.

## Arabic reply examples

- Quota: «وصلت إلى حصة الملصقات المسموحة خلال آخر 24 ساعة...»
- Rate limit: «الطلبات سريعة جدًا. سأعالج طلبك بعد قليل.»
- Corrupt media: «تعذّر قراءة الوسائط. قد يكون الملف تالفًا أو غير مكتمل.»
- Permission: «هذا الأمر متاح للمشرفين فقط.»
- Audio disabled: «ملصقات الصوت غير مفعّلة حاليًا...»
- NSFW held: «🛑 تم إيقاف هذا المحتوى للمراجعة، ولن يتم إنشاء الملصق الآن. سيراجعه مشرف البوت.»
