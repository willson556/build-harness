"""The speech models: where each comes from, its SHA-256, and fetching it on first use.

Models are not in the image (decided 2026-12-16: "download on first start"): an engine's files are downloaded the first
time it loads, into `$VOICE_SVC_HOME/models` (the image's `/models` volume), each checked against the SHA-256 pinned
here before it is used. A file that is there already is hashed once; `.verified.json` then remembers it by size and
modification time, so later starts (and updates of the image) neither hash nor download it again.

A path set in the environment (`PARAKEET_DIR`, `TURN_MODEL`, `SILERO_MODEL`, `KOKORO_MODEL`, `KOKORO_VOICES`) is the
operator's own file: it is used as it is, never downloaded or checked. `SPEECH_DOWNLOAD=0` forbids downloads (a missing
model then makes its engine unavailable, with the reason on /status).

Pocket's files come through the Hugging Face cache (`$HF_HOME`, default `<models>/hf`) at the revisions pocket-tts
itself pins; they are fetched here first (`ensure_pocket`) so their hashes are checked too. Licences: LICENSES.md.
"""
from __future__ import annotations

import hashlib
import json
import os
import threading
import time
import urllib.request
from pathlib import Path

HF = "https://huggingface.co"
PARAKEET_REV = "84b478d541cdbf0c296a7ab5f1e20a6f8f998114"
PARAKEET = f"{HF}/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8/resolve/{PARAKEET_REV}"
TURN_REV = "f766f81d3cfdf7737ac64aad813d91bbfd56bf93"
KOKORO = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0"

# engine -> [(file under models/, url, sha256, size)]; FILE_ATTR names the Settings path each file belongs to
FILES: dict[str, list[tuple[str, str, str, int]]] = {
    "parakeet": [
        ("parakeet-tdt-0.6b-v2-int8/encoder.int8.onnx", f"{PARAKEET}/encoder.int8.onnx",
         "92a10bd9c23936ea0566c29f963bc57c2a5df4261b6a8921c39abea66557ca8b", 652282309),
        ("parakeet-tdt-0.6b-v2-int8/decoder.int8.onnx", f"{PARAKEET}/decoder.int8.onnx",
         "4d097bae3bac5c96018d5293ba39f1b657296102b142affda40378f38b020f41", 7257753),
        ("parakeet-tdt-0.6b-v2-int8/joiner.int8.onnx", f"{PARAKEET}/joiner.int8.onnx",
         "77a29f3e5ac7d37074e0af465391b80f314015d5b97f0f90c6c7767f1d56f428", 1739080),
        ("parakeet-tdt-0.6b-v2-int8/tokens.txt", f"{PARAKEET}/tokens.txt",
         "ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d", 9384),
    ],
    "turn": [
        ("smart-turn-v3.2-cpu.onnx", f"{HF}/pipecat-ai/smart-turn-v3/resolve/{TURN_REV}/smart-turn-v3.2-cpu.onnx",
         "2bb026316b14a660486a75b1733cd3fbab8c2fd0314dc9af7be49f8cca967e4f", 8679182),
    ],
    "silero": [
        ("silero_vad.onnx", "https://github.com/snakers4/silero-vad/raw/v6.2/src/silero_vad/data/silero_vad.onnx",
         "1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3", 2327524),
    ],
    # meeting mode (speech/meeting.py): voice fingerprints and who-speaks-when, both from the sherpa-onnx project's exports
    "titanet": [
        ("nemo_en_titanet_small.onnx",
         "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/nemo_en_titanet_small.onnx",
         "ad4a1802485d8b34c722d2a9d04249662f2ece5d28a7a039063ca22f515a789e", 40257283),
    ],
    "segmentation": [
        ("sherpa-onnx-pyannote-segmentation-3-0/model.onnx",
         f"{HF}/csukuangfj/sherpa-onnx-pyannote-segmentation-3-0/resolve/9403a6902bb58e3d5ae8c7e77c3422de279db2e0/model.onnx",
         "220ad67ca923bef2fa91f2390c786097bf305bceb5e261d4af67b38e938e1079", 5992913),
    ],
    "kokoro": [
        ("kokoro-v1.0.onnx", f"{KOKORO}/kokoro-v1.0.onnx",
         "7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5", 325532387),
        ("voices-v1.0.bin", f"{KOKORO}/voices-v1.0.bin",
         "bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d", 28214398),
    ],
}
# the Settings path attribute of each file (an operator-set path skips that file's pin and download)
FILE_ATTR = {"nemo_en_titanet_small.onnx": "titanet_model", "sherpa-onnx-pyannote-segmentation-3-0/model.onnx": "segment_model",
             "voices-v1.0.bin": "kokoro_voices", "kokoro-v1.0.onnx": "kokoro_model", "silero_vad.onnx": "silero_model",
             "smart-turn-v3.2-cpu.onnx": "turn_model"}
FILE_ATTR.update({rel: "parakeet_dir" for rel, *_ in FILES["parakeet"]})

# Pocket (pocket-tts 4.0.1 pins these revisions in its config and utils): repo file -> sha256
POCKET_REPO = "kyutai/pocket-tts-without-voice-cloning"
POCKET_REV = "a7056f505a4a8ca72d8b5fb1440071d6f1a35739"
POCKET_TOKENIZER_REV = "00eac05ed3d16bdc3f6b5d598874019c34a89214"
POCKET_MODEL = ("languages/english/model.safetensors",
                "4c56cbd171c63e8a26ea61f5d48b8a0cd8f3c51f4652c0ab9a19bfcced8c931d")
POCKET_TOKENIZER = ("languages/english/tokenizer.json",
                    "f498428e1eafee50492f7be13dc9bfafcfc12e508cd0eb1b01c92ecd5d8c6687")
POCKET_VOICE_SHA = {
    "alba": "5850f417028fb2bf6de31e5e395e56ee7a21ac0e52ef31aebd4a6a2847d72e9c",
    "anna": "626a19a37e3cbf5cac1e6893748c3f0dd2081b26b1ce787ae0deb42cb1ddb7f6",
    "azelma": "3073cbb90cd659fbfe15aa38449ddd4588c6d6c1a1de64fa36422bbb95f96b4e",
    "bill_boerst": "a4510681c5ca6ac978b9fee83fc8a0d6569f7627b380caab0c5d23c53e4c0607",
    "caro_davy": "90309a130521328aa79f33b5ccc6008ba26163f621967455c0ed5c7b9e2854fd",
    "charles": "007c66f069aa3a564139974e5d4e1e1902ae95d91e76963bee64f4309a75cf8f",
    "cosette": "5f0a7ce2562a9320f026bd0694c8cc18f14e8140795f46e08eddb4f1fd410aed",
    "eponine": "ea923ff050147966af1c7ebd0978fd16f099ead813dfcd1fd2f927d709307f50",
    "eve": "4444e6c2671a068ce385bba95fa6dd079e6432e51979ad1bfccd48d618363412",
    "fantine": "2c3cde0d2324a9bf4d77dc28f9bfb9fe78e8e1f8c29a412f035fb4855b09fda3",
    "george": "566330f66e20f95efd4fbea1e399e26dd84cf8e3ab1606e0114604e473dbc9fd",
    "jane": "f802b7b0ce91578dc5448e1cdf4827695e64a34cc6b2f95989dc335082522887",
    "javert": "2bfe465c053195e9650cbdee889de3c941971ced3f2c69f71ad3e91cde202948",
    "jean": "61a8e5b72bdffc69d58b6dc070e0b2e46ad9fc70c420916ab19f40fe111287ec",
    "marius": "05621a1fa88bfe110063dd6fd206d0262891e374a36a04edc309317e961f14c9",
    "mary": "fc75f7c7cefa8c0b1957ac564037dfaac053dd067ceeffff27982f87314b5a35",
    "michael": "9f6538650ed3b664ab847d05244f51f04db22ce7ea00e2b285f51d91d6308ce0",
    "paul": "940ebd4c051aec0a9f7802f5ba36f3265be68029f5ae01c4b1322d50cfb4e03d",
    "peter_yearsley": "f0eb3f23bb8e2ce5203a27ee4369ebeba07eda564cecebd84ccbdb4d9507cbca",
    "stuart_bell": "5f1131db588c711127179a65f9eaaeb23b1ff0f5d460352e066c447858abdeb8",
    "vera": "fe136ebb9c88b65803e73ab8fc04fcc7faaa5aa790559bdab3d2382826eea44a",
    "jarvis": "9f8e796d5683c0148b100873d7c9a46750a0a9cc7e5dcd7fd8fff9ff48b20162",
}
# Pocket voices that ship inside the service (speech/voices/<name>.safetensors; provenance in VOICES.md), never downloaded
LOCAL_POCKET_VOICES = {"jarvis"}
LOCAL_VOICE_DIR = Path(__file__).resolve().parent / "voices"
_local_ok: set[str] = set()

# one lock per file (a first Kokoro download must not hold up Pocket's voices), and one for .verified.json's read-modify-write
_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()
_stamp_lock = threading.Lock()


def _lock_for(key: str) -> threading.Lock:
    with _locks_guard:
        return _locks.setdefault(key, threading.Lock())


class ModelError(Exception):
    pass


def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        while b := f.read(1 << 20):
            h.update(b)
    return h.hexdigest()


def _stamp(p: Path) -> list:
    st = p.stat()
    return [st.st_size, st.st_mtime_ns]


class Verified:
    """`<models>/.verified.json`: {path: [size, mtime_ns, sha256]} of files already hashed."""

    def __init__(self, models: Path):
        self.path = models / ".verified.json"
        try:
            self.d = json.loads(self.path.read_text())
        except (OSError, ValueError):
            self.d = {}

    def ok(self, p: Path, sha: str) -> bool:
        e = self.d.get(str(p))
        try:
            return bool(e) and e[2] == sha and e[:2] == _stamp(p)
        except OSError:
            return False

    def add(self, p: Path, sha: str) -> None:
        with _stamp_lock:
            try:            # merge with what is on disk now (another file's entry may have been added since we read it)
                self.d = {**json.loads(self.path.read_text()), **self.d}
            except (OSError, ValueError):
                pass
            self.d[str(p)] = [*_stamp(p), sha]
            tmp = self.path.with_name(f".verified.{os.getpid()}.{threading.get_ident()}.tmp")
            try:
                tmp.write_text(json.dumps(self.d, indent=0))
                os.replace(tmp, self.path)
            except OSError:
                tmp.unlink(missing_ok=True)     # read-only models folder: it is hashed again next start, no harm


def _download(url: str, dest: Path, sha: str, size: int | None) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    # a name of its own: two processes sharing the folder (a test instance, two containers on one volume) never write one file
    part = dest.with_name(f"{dest.name}.{os.getpid()}.{threading.get_ident()}.part")
    for old in dest.parent.glob(f"{dest.name}.*.part"):     # left by a download that was killed (a live one writes every second)
        try:
            if time.time() - old.stat().st_mtime > 600:
                old.unlink()
        except OSError:
            pass
    h = hashlib.sha256()
    t0 = time.monotonic()
    req = urllib.request.Request(url, headers={"User-Agent": "build-voice/1"})
    print(f"speech: downloading {dest.name} ({(size or 0) / 1e6:.0f} MB) from {url.split('/')[2]}", flush=True)
    try:
        with urllib.request.urlopen(req, timeout=60) as r, open(part, "wb") as f:
            while b := r.read(1 << 20):
                h.update(b)
                f.write(b)
    except BaseException:
        part.unlink(missing_ok=True)
        raise
    got = h.hexdigest()
    if got != sha:
        part.unlink(missing_ok=True)
        raise ModelError(f"{dest.name}: downloaded file has SHA-256 {got[:16]}..., expected {sha[:16]}...")
    os.replace(part, dest)
    print(f"speech: {dest.name} downloaded and checked in {time.monotonic() - t0:.0f} s", flush=True)


def ensure_file(models: Path, rel: str, url: str, sha: str, size: int | None, download: bool,
                verified: Verified | None = None) -> Path:
    p = models / rel
    v = verified or Verified(models)
    if p.exists():
        if v.ok(p, sha):
            return p
        got = sha256_file(p)
        if got == sha:
            v.add(p, sha)
            return p
        if not download:
            raise ModelError(f"{rel} has SHA-256 {got[:16]}..., expected {sha[:16]}... (SPEECH_DOWNLOAD=0)")
        print(f"speech: {rel} does not match its pinned SHA-256; downloading it again", flush=True)
    elif not download:
        raise ModelError(f"{rel} is missing and SPEECH_DOWNLOAD=0")
    try:
        _download(url, p, sha, size)
    except ModelError:
        raise
    except Exception as e:  # noqa: BLE001  (network, disk)
        raise ModelError(f"{rel}: download failed ({type(e).__name__}: {e})") from e
    v.add(p, sha)
    return p


def ensure(engine: str, s) -> None:
    """Make sure an engine's pinned files are there and match (blocking: downloads on first use)."""
    if engine == "pocket":
        ensure_pocket(s, s.default_voice("pocket"))
        return
    if engine not in FILES:
        return
    for rel, url, sha, size in FILES[engine]:
        if FILE_ATTR.get(rel) in s.custom:
            continue
        with _lock_for(rel):
            ensure_file(s.models, rel, url, sha, size, s.download)


def _hf_file(repo: str, filename: str, rev: str, sha: str, download: bool) -> Path:
    from huggingface_hub import hf_hub_download
    try:
        p = Path(hf_hub_download(repo, filename, revision=rev, local_files_only=not download))
    except Exception as e:  # noqa: BLE001
        raise ModelError(f"{repo}/{filename}: {'download failed' if download else 'not cached'} "
                         f"({type(e).__name__}: {e})") from e
    real = p.resolve()      # the cache's blob (snapshots/ holds links to it)
    v = Verified(Path(os.environ.get("HF_HOME") or Path.home() / ".cache/huggingface"))
    if v.ok(real, sha):
        return p
    got = sha256_file(real)
    if got != sha:
        raise ModelError(f"{repo}/{filename} has SHA-256 {got[:16]}..., expected {sha[:16]}...")
    v.add(real, sha)
    return p


def ensure_pocket(s, voice: str | None = None) -> None:
    """Pocket's weights, tokenizer and one stock voice through the Hugging Face cache, checked against the pins."""
    with _lock_for("pocket"):
        _hf_file(POCKET_REPO, POCKET_MODEL[0], POCKET_REV, POCKET_MODEL[1], s.download)
        _hf_file(POCKET_REPO, POCKET_TOKENIZER[0], POCKET_TOKENIZER_REV, POCKET_TOKENIZER[1], s.download)
    if voice:
        ensure_pocket_voice(voice, s.download)


def pocket_voice_path(voice: str) -> Path | None:
    """The shipped file of a local Pocket voice, else None (a stock voice from Hugging Face)."""
    return LOCAL_VOICE_DIR / f"{voice}.safetensors" if voice in LOCAL_POCKET_VOICES else None


def ensure_pocket_voice(voice: str, download: bool = True) -> Path | None:
    """Check a Pocket voice's pinned file: a shipped one in place (its path is returned), a stock one through the HF cache."""
    sha = POCKET_VOICE_SHA.get(voice)
    if sha is None:
        raise ModelError(f"no pinned Pocket voice {voice}")
    local = pocket_voice_path(voice)
    if local is not None:
        with _lock_for(f"pocket-voice:{voice}"):
            if not local.is_file():
                raise ModelError(f"shipped Pocket voice {voice} is missing ({local})")
            if voice not in _local_ok:     # hashed once per process (6 MB, a few ms); nothing is written next to the code
                got = sha256_file(local)
                if got != sha:
                    raise ModelError(f"shipped Pocket voice {voice} has SHA-256 {got[:16]}..., expected {sha[:16]}...")
                _local_ok.add(voice)
        return local
    with _lock_for(f"pocket-voice:{voice}"):
        _hf_file(POCKET_REPO, f"languages/english/embeddings/{voice}.safetensors", POCKET_REV, sha, download)
