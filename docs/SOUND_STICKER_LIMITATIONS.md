# Sound Sticker Intermittent Playback Issue

## Problem
Some sound stickers sent by the bot show "تعذر تشغيل صوت الملصق" (cannot play sticker sound) on certain phones even though the sticker appears and animates correctly. Videos that were working before may suddenly stop working, and vice versa.

## Root Cause
Sound sticker playback in WhatsApp depends on **recipient-side AB (A/B test) flags**, not just the sender's data:

```
WAWebMessageStickerBubble.react:
P = isConversationDisplay(displayType)
  && isSoundStickerPlayable(msg)      // true if stickerAudio metadata exists ✓
  && isSoundStickerPlaybackEnabled()  // ← AB flag, FALSE on some accounts/devices
```

- `isSoundStickerConsumptionEnabled()` — controls whether the client recognizes the feature
- `isSoundStickerCreationEnabled()` — controls whether the client accepts audio attachments
- `isSoundStickerPlaybackEnabled()` — controls whether tapping plays the sound

The bot patches these three functions to `true` **on its own WhatsApp Web page** so it can *send* sound stickers. But the **recipient's WhatsApp client** runs its own checks based on their account/device combination. If the AB flag is off for them, the sticker shows the error toast instead of playing.

## Why Only Some Videos Fail

The same sticker payload is generated identically regardless of source video. However:

1. **AB flag rollouts are gradual** — new WhatsApp app versions or backend updates enable the feature for some accounts first. A video tested yesterday might fail today if the recipient hasn't been rolled out yet.
2. **App version differences** — older WhatsApp versions don't include the playback code path at all.
3. **Android vs iOS** — sound sticker support rolled out unevenly across platforms.
4. **Account A/B test** — WhatsApp experiments with different features per account; your personal WhatsApp account may have the flag enabled while others don't.

## How to Verify

Send yourself a test sound sticker from the bot using `#audio` on any video, then check on your phone:
- If the sticker plays → the recipient device supports it
- If you see "تعذر تشغيل صوت الملصق" → your device/app version doesn't have the flag enabled

The same sticker will play on devices/WhatsApp versions where the flag is enabled.

## What We Can Control

| Aspect | Status |
|---|---|
| Sticker audio payload structure | ✅ Valid — verified against WhatsApp Web internals |
| Audio encoding (OGG/Opus 48kHz mono) | ✅ Standard format matching voice notes |
| Media upload & encryption | ✅ Verified via local decryption test |
| Proto generation (audioMessage inside stickerMessage) | ✅ Confirmed present in outgoing protobuf |
| Recipient playback gating | ❌ Controlled by WhatsApp server AB flags |

There is no code change on our side that can force the recipient's client to play the sound. The only options are:
- Ask users to update to the latest WhatsApp version
- Wait for the AB rollout to reach their account
- Use the regular animated sticker as fallback (the sticker image always works)
