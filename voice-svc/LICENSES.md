# Models and third-party code in build's speech service

The image contains no model weights (one small voice file is the exception, see `VOICES.md`). Each model below is downloaded the first time its engine loads, from the address
in `speech/models.py`, and checked against the SHA-256 pinned there. Licences were read from each model card on
2026-12-16.

| Used for | Model | Author | Licence | Source |
|---|---|---|---|---|
| Speech to text (default) | Parakeet-TDT 0.6B v2, int8 ONNX export for sherpa-onnx | NVIDIA (weights); k2-fsa / sherpa-onnx project (ONNX export) | CC-BY-4.0 | huggingface.co/nvidia/parakeet-tdt-0.6b-v2, huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8 |
| End of turn | Smart Turn v3.2 (CPU ONNX) | Daily (pipecat-ai) | BSD-2-Clause | huggingface.co/pipecat-ai/smart-turn-v3 |
| Voice activity (streaming STT) | Silero VAD v6.2 (ONNX) | Silero Team | MIT | github.com/snakers4/silero-vad |
| Meeting mode: voice fingerprints | NeMo TitaNet-small (ONNX export by sherpa-onnx) | NVIDIA (model); k2-fsa / sherpa-onnx (export) | Apache-2.0 (the NeMo toolkit licence, which NVIDIA's NGC model card names as the model's) | catalog.ngc.nvidia.com/orgs/nvidia/teams/nemo/models/titanet_small, github.com/k2-fsa/sherpa-onnx (release speaker-recongition-models) |
| Meeting mode: who speaks when | pyannote segmentation-3.0 (ONNX export by sherpa-onnx) | CNRS / pyannote; k2-fsa (export) | MIT | huggingface.co/pyannote/segmentation-3.0, huggingface.co/csukuangfj/sherpa-onnx-pyannote-segmentation-3-0 |
| Text to speech (default) | Pocket TTS, English, without voice cloning, and its stock voices | Kyutai | CC-BY-4.0 (weights); MIT (pocket-tts code) | huggingface.co/kyutai/pocket-tts-without-voice-cloning |
| Text to speech (optional) | Kokoro-82M v1.0 ONNX and voices | hexgrad (model); thewh1teagle (ONNX files, kokoro-onnx) | Apache-2.0 | huggingface.co/hexgrad/Kokoro-82M, github.com/thewh1teagle/kokoro-onnx |

**Attribution (CC-BY-4.0).** Speech recognition uses NVIDIA's Parakeet-TDT 0.6B v2, licensed under CC-BY-4.0
(https://creativecommons.org/licenses/by/4.0/), converted to ONNX by the sherpa-onnx project and quantised to int8.
Speech synthesis uses Kyutai's Pocket TTS, licensed under CC-BY-4.0. Neither model was modified by build.

Voices: Pocket's predefined stock voices (alba is the default), Kokoro's published voice pack, and one voice file that
ships inside the service, "jarvis" (`speech/voices/jarvis.safetensors`): a Pocket voice state a contributor made from
a short recording of his own voice, with his consent. Its provenance, consent and an open licence caveat are recorded
in `VOICES.md`. The service itself does no voice cloning and ships no recordings of anyone.

## Vendored code
- `speech/whisper_features.py`: Whisper-style log-mel features, from pipecat-ai 1.18.0 (Copyright 2024-2026 Daily,
  BSD-2-Clause), itself derived from Hugging Face Transformers (Copyright 2022-2023 The HuggingFace Inc. team,
  Apache-2.0). Unchanged apart from a note at the top.
- `speech/meeting.py`: meeting mode's speaker split and clustering, moved from build's own meeting-svc (no third-party code).
- `speech/silero.py`: a small ONNX wrapper written here, with the same calling convention as Pipecat's
  `SileroOnnxModel` (BSD-2-Clause).

## Python packages
Installed from PyPI (and torch from the PyTorch CPU index) at the versions in `requirements.txt`; each keeps its own
licence: FastAPI and Starlette (MIT), Uvicorn (BSD-3-Clause), websockets (BSD-3-Clause), NumPy and SciPy (BSD-3-Clause),
soundfile (BSD-3-Clause), soxr (LGPL-2.1+), ONNX Runtime (MIT), sherpa-onnx (Apache-2.0), kokoro-onnx (MIT),
pocket-tts (MIT), huggingface_hub (Apache-2.0), PyTorch (BSD-3-Clause). ffmpeg comes from Debian's package (LGPL/GPL).
