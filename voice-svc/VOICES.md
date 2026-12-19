# Voices that ship with the speech service

Every Pocket voice except the one below is a stock voice from Kyutai, downloaded on first use (see `LICENSES.md`).
This file records the provenance of each voice file that ships inside the service itself (`speech/voices/`).

## jarvis (shown as "Jarvis")

| | |
|---|---|
| File | `speech/voices/jarvis.safetensors`, 6,195,000 bytes, SHA-256 `9f8e796d5683c0148b100873d7c9a46750a0a9cc7e5dcd7fd8fff9ff48b20162` (pinned in `speech/models.py`) |
| Whose voice | David, a contributor: his own voice, from a recording of about 10 seconds in which he does his own impression of a fictional AI butler. No actor's or other person's voice was used. |
| Consent | David made the file himself and asked in writing (2026-12-18) for it to be packaged as a stock voice. The written request is kept by the maintainer, not in this repository. |
| How it was made | Pocket TTS (Kyutai) with its voice-cloning weights: the recording was turned into a Pocket voice state and saved as `.safetensors` (18 small tensors, no code). The recording itself is not shipped. The service loads the file with the stock, no-cloning Pocket weights; it does not clone voices. |
| Added | 2026-12-18 |
| Licence | The Pocket TTS model and voice format are Kyutai's, CC-BY-4.0 (see the attribution in `LICENSES.md`). |
| Caveat | Kyutai's voice-cloning weights are gated behind terms that David accepted on his own account. Whether those terms allow a voice state made with them to be redistributed in a public release was **not checked**; the maintainer decided to ship it knowing that. If Kyutai or David asks for its removal, delete the file and its entries in `speech/settings.py` and `speech/models.py` (the service restarts on the next deploy). |

The name is the one its maker gave it; it implies no affiliation with any film or studio. It is not the default voice.
