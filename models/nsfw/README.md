# NSFW detection model

This directory holds the local NSFW image classifier used by the sticker bot.

## Required file

Place the quantized ONNX model here:

```
models/nsfw/nsfw_image_detection_26_quantized_model.onnx
```

The file is **included in this repository** (~83 MiB, below GitHub's 100 MiB
per-file limit) so a fresh clone works without an extra download step. It can
also be obtained from:

- <https://huggingface.co/Falconsai/nsfw_image_detection_26>

The upstream copy is gated on Hugging Face; accept the gate there before
downloading it manually. Keep the file name exactly as above, or set
`NSFW_MODEL_PATH` to its absolute path.

- SHA-256 (the copy used during development):
  `B37592545DD0CCDD9F01AD96B08EBCA09DA8EABDE3593FD8EE5713369F8ACE50`
- Size: 87,132,570 bytes

## Label order

`labels.json` maps the ONNX output index to a label:

```json
{ "0": "nsfw", "1": "normal" }
```

This **2026** model uses `0 = nsfw, 1 = normal`. The older
`Falconsai/nsfw_image_detection` model uses the opposite order
(`0 = normal, 1 = nsfw`). If you replace the model, verify the order and update
`labels.json`; the bot refuses to start if the file does not contain exactly one
`nsfw` label.

## Preprocessing

The bot preprocesses frames exactly like the ViT image processor used to train
this model:

- resize to 224×224 (stretch, bilinear/cubic)
- RGB
- rescale to `[0, 1]`
- normalize with mean `[0.5, 0.5, 0.5]` and std `[0.5, 0.5, 0.5]`
- input layout `[batch, 3, 224, 224]` (`float32`)

Input tensor name is `input`; output tensor name is `output` (logits for two
classes).

## License and attribution

Model: `Falconsai/nsfw_image_detection_26`, license Apache-2.0, marked
"Not-For-All-Audiences" on Hugging Face. The bot processes media locally and
never uploads it to a third-party service.
