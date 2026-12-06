# NSFW filter and admin review

The bot screens every visual source **before** it builds a sticker. Screening is
local: the ONNX model runs in a dedicated worker thread, media never leaves the
machine, and no third-party moderation API is used.

When a source is classified as NSFW:

1. no sticker is created or sent;
2. the requester receives a neutral Arabic notice;
3. the source stays pinned in the media cache;
4. every number in `ADMIN_NUMBERS` receives a DM with the score and an
   8-character review id;
5. a global admin can approve or reject the review with `#nsfw`.

This is intentionally **fail closed**: if the filter is enabled and the model or
frame extraction cannot run, the job fails and no sticker is produced.

## How screening works

| Source | Frames inspected |
|---|---|
| JPEG/PNG/WebP/AVIF/BMP/TIFF | one frame, resized to 224×224 |
| MP4/WebM/MOV/... | up to `NSFW_VIDEO_MAX_FRAMES` frames sampled across the duration |
| Animated GIF/WebP | up to `NSFW_VIDEO_MAX_FRAMES` frames sampled with ffmpeg |

Static images use `sharp` to rotate, stretch to 224×224, drop alpha and convert
to RGB. Videos and animated images use `ffmpeg` with an `fps` filter derived from
the probed duration, so the clip is sampled from the first frame to the end
rather than only its opening seconds. The score for a source is the **maximum**
score across its frames: one explicit frame is enough to hold the source.

Audio-only messages are not sent to the image classifier. The `video_audio`
path (a video used for a sound sticker) is screened because it contains video.

## Model

The default model is `Falconsai/nsfw_image_detection_26`, a quantized ViT
binary classifier.

- File: `models/nsfw/nsfw_image_detection_26_quantized_model.onnx`
- Labels: `models/nsfw/labels.json` → `{ "0": "nsfw", "1": "normal" }`
- Input: `input`, `float32[ batch, 3, 224, 224 ]`
- Output: `output`, `float32[ batch, 2 ]` logits
- Preprocessing: stretch to 224×224, RGB, `(value / 255 - 0.5) / 0.5`
- SHA-256 of the development copy:
  `B37592545DD0CCDD9F01AD96B08EBCA09DA8EABDE3593FD8EE5713369F8ACE50`

> **Label-order warning.** The 2026 model uses index 0 for `nsfw`. The older
> `Falconsai/nsfw_image_detection` model uses index 1. `labels.json` is the
> single source of truth. The bot refuses to start unless the file contains
> exactly one `nsfw` label, and the startup log prints the chosen index.

The `.onnx` file is **not committed** (it is large and behind a Hugging Face
gate). See `models/nsfw/README.md` for download instructions, the license, and
the hash. A Git LFS pointer or an incomplete file is detected at startup with a
clear error instead of silently loading broken weights.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `NSFW_FILTER_ENABLED` | `true` | Master switch. Disabling it logs a warning and stops screening. |
| `NSFW_MODEL_PATH` | `models/nsfw/nsfw_image_detection_26_quantized_model.onnx` | Absolute or cwd-relative ONNX path. |
| `NSFW_LABELS_PATH` | `models/nsfw/labels.json` | Absolute or cwd-relative labels path. |
| `NSFW_THRESHOLD` | `0.8` | NSFW probability at or above this value blocks the source. |
| `NSFW_VIDEO_MAX_FRAMES` | `8` | Frame sample budget for videos and animations. |
| `NSFW_THREADS` | `2` | ONNX Runtime intra-op threads. |
| `NSFW_REVIEW_TTL_HOURS` | `24` | Pending reviews expire and release their pin after this many hours. |
| `NSFW_FFMPEG_TIMEOUT_MS` | `30000` | Timeout for one video frame-extraction pass. |

If the filter is enabled and initialization fails, the process exits. This
includes a missing model, a missing/invalid labels file, a model load error, and
an ONNX worker crash during startup. `/readyz` also reports
`checks.nsfw_model_ready`.

Keep the model and labels together when you change versions. A safe image
scores high on the `normal` index; a model/label mismatch can block every safe
sticker.

## Admin review flow

Global admins (`ADMIN_NUMBERS`) receive a DM containing the held media itself,
with the review details as the caption:

```text
🚫 محتوى محتمل غير مناسب
المعرف: 1a2b3c4d
النوع: وسائط مرئية
الصيغة: image/jpeg
الدرجة: 99.3% (الحد 80%)
الإطارات المفحوصة: 1
المرسل: ...
المحادثة: خاصة (...)
أُرفق المحتوى الأصلي للمعاينة فقط، ولن يُنشأ الملصق حتى تقرر.

للموافقة: `#nsfw approve 1a2b3c4d`
للرفض: `#nsfw reject 1a2b3c4d`
للموافقة على الكل: `#nsfw approve all`
للرفض على الكل: `#nsfw reject all`
```

The image or video is attached to that DM so the admin can judge the content
before approving or rejecting it. If WhatsApp cannot send the media (for example
because the format is unsupported or the file is too large), the bot queues a
text-only fallback that says the preview could not be attached.

Commands (DM only, global admin only):

| Command | Effect |
|---|---|
| `#nsfw list` | Lists up to 10 pending reviews with score and age. |
| `#nsfw preview <id>` | Re-sends the held image/video to the admin (useful for older reviews or a lost message). |
| `#nsfw approve <id>` | Enqueues the original job with `nsfwOverride`, bypassing the classifier once. |
| `#nsfw reject <id>` | Drops the source, releases its pin, and (in private chats) notifies the requester. |
| `#nsfw approve all` | Approves up to 50 pending reviews in one command. |
| `#nsfw reject all` | Rejects up to 50 pending reviews in one command. |
| `#nsfw help` | Shows the command list. |

Approval is idempotent (`nsfw-approve:<review id>`). The job is enqueued
**before** the review row is marked approved, so a crash cannot leave an
approved review with no job. The approved payload has `automatic: false` so a
stale `#audio` request from the original message cannot cancel it. The review
pin is released when the approved job succeeds, when it dead-letters, or when
the review expires.

The review source is pinned with an extra media-cache reference. At startup the
bot runs `mediaCache.resetRefs()`, then re-pins pending and actively approved
reviews **before** the media sweep, so a review cannot lose its source during a
restart. Pending reviews older than the TTL are expired and unpinned by the
periodic maintenance sweep.

## Privacy

- Screening is local. No image, frame, score, or chat text is uploaded to a
  moderation service.
- The source is retained only while a review is pending or its approved job is
  still active, and it is subject to the normal media-cache TTL after the pin is
  released.
- Admin alerts contain the held image or video itself so the configured global
  admin can review it, plus the requester's WhatsApp id, the chat id, the MIME
  type, the score, and the frame count. They do not contain the original
  message text. The media is sent only to `ADMIN_NUMBERS` private DMs.
- `audit_log` records `nsfw.block`, `nsfw.approve`, `nsfw.reject`, and
  `nsfw.expire` with ids and scores, not media. See `PRIVACY.md`.

## Performance

The model runs in a worker thread, so the main event loop keeps handling
WhatsApp messages. On the development machine the worker starts in well under a
second, a single image check is roughly 100–200 ms, and an 8-frame video check is
roughly 1–2 s including ffmpeg. The exact cost depends on CPU and video length;
`NSFW_THREADS` controls inference parallelism.

Video checks are bounded by:
- the frame budget (`NSFW_VIDEO_MAX_FRAMES`);
- the ffmpeg timeout (`NSFW_FFMPEG_TIMEOUT_MS`);
- the job timeout (`JOB_TIMEOUT_MS`).

## Testing

`npm test` includes:
- label parsing and the exactly-one-`nsfw` rule;
- static image and video frame extraction;
- a blocked sticker is held, pinned, and approved exactly once;
- the held image/video preview is sent to the admin with the review caption;
- a failed preview falls back to one text alert;
- reject and expiry pin release;
- startup re-pin/release reconciliation;
- `#nsfw` permission, DM-only, list, and approve behavior;
- a real-model smoke test that is **skipped** when the `.onnx` file is absent.

The real-model test uses the local file:

```powershell
npm test
```

## Troubleshooting

- **`NSFW model not found`** — place the `.onnx` file in `models/nsfw/` or set
  `NSFW_MODEL_PATH`. See `models/nsfw/README.md`.
- **`Git LFS pointer`** — download the real weights, or run
  `git lfs install && git lfs pull` if the repository tracks them.
- **`must contain exactly one "nsfw" label`** — fix `labels.json`. Do not guess
  the order; check the model card.
- **Every safe image is blocked** — the label order is probably wrong. The 2026
  model uses index 0 for NSFW. Run the real-model test and inspect
  `service.nsfwIndex`.
- **A false positive** — lower `NSFW_THRESHOLD` or approve the review manually.
  Approval only bypasses that one source.
- **`#nsfw` says "global admin only" even though the number is in
  `ADMIN_NUMBERS`** — WhatsApp may use a LID (`...@lid`) for the sender. The bot
  resolves the LID to the configured phone automatically; retry after a moment,
  then check the logs. See `TROUBLESHOOTING.md` → *Global admin is not
  recognised*.
- **A review expired before you saw it** — increase `NSFW_REVIEW_TTL_HOURS`.
  Expired sources are released and cannot be approved later.
- **`/readyz` 503 with `nsfw_model_ready: false`** — the worker crashed or is
  still loading. Check the logs for `NSFW classifier worker error`; a failed
  model load is fatal at startup, but a runtime crash keeps the process up with
  screening unavailable.
- **Video checks are slow** — lower `NSFW_VIDEO_MAX_FRAMES` (prepare for lower
  coverage) or raise `NSFW_FFMPEG_TIMEOUT_MS` if the timeout is the problem.

## Limitations

- The classifier is probabilistic. Borderline images can pass (false negatives)
  or be held (false positives). The review queue exists for the latter. Tune the
  threshold for your community.
- Audio-only content and text are not screened.
- Very long videos are sampled, not inspected frame by frame. Explicit content
  that appears only in an unsampled moment can be missed.
- The model is trained for binary NSFW imagery; it is not a general safety or
  age-verification system.
