"""voice-svc: local speech-to-text (faster-whisper) and text-to-speech (Kyutai Pocket TTS, Kokoro fallback) for the build voice mode.

Internal only (the build app is the only caller; never publish this port). Model dir: $VOICE_SVC_HOME/models.
"""
import asyncio, io, os, subprocess, time
from pathlib import Path

import numpy as np
import soundfile as sf
from fastapi import FastAPI, HTTPException, Request, Response
from pydantic import BaseModel

ROOT = Path(os.environ.get("VOICE_SVC_HOME", Path.home() / ".local/opt/voice-svc"))
MODELS = ROOT / "models"
os.environ.setdefault("HF_HOME", str(MODELS / "hf"))

from faster_whisper import WhisperModel  # noqa: E402  (after HF_HOME)

STT_MODEL = os.environ.get("STT_MODEL", "large-v3-turbo")
STT_THREADS = int(os.environ.get("STT_THREADS", "8"))
STT_PROMPT = os.environ.get("STT_PROMPT", "")  # vocabulary hint, e.g. host and project names
TTS_ENGINE = os.environ.get("TTS_ENGINE", "pocket").lower()  # pocket | kokoro
if TTS_ENGINE not in ("pocket", "kokoro"):
    raise SystemExit(f"TTS_ENGINE must be pocket or kokoro, got {TTS_ENGINE}")
TTS_VOICE = os.environ.get("TTS_VOICE") or ("alba" if TTS_ENGINE == "pocket" else "af_heart")
TTS_THREADS = int(os.environ.get("TTS_THREADS", "4"))  # torch threads for Pocket
POCKET_VOICES = ["alba", "anna", "azelma", "bill_boerst", "caro_davy", "charles", "cosette", "eponine", "eve",
                 "fantine", "george", "jane", "javert", "jean", "marius", "mary", "michael", "paul",
                 "peter_yearsley", "stuart_bell", "vera"]
MAX_AUDIO_BYTES = 25 * 1024 * 1024
MAX_TTS_CHARS = 2000

app = FastAPI()
whisper = WhisperModel(STT_MODEL, device="cpu", compute_type="int8", cpu_threads=STT_THREADS)
# Only the selected engine is imported and loaded (RAM is tight: Pocket ~1.7 GB, Kokoro ~1 GB).
if TTS_ENGINE == "kokoro":
    from kokoro_onnx import Kokoro  # noqa: E402
    kokoro = Kokoro(str(MODELS / "kokoro-v1.0.onnx"), str(MODELS / "voices-v1.0.bin"))
    VOICES = sorted(kokoro.get_voices())
else:
    import torch  # noqa: E402
    from pocket_tts import TTSModel  # noqa: E402
    torch.set_num_threads(TTS_THREADS)
    pocket = TTSModel.load_model()
    VOICES = POCKET_VOICES
    _pocket_states: dict = {}
# One job per engine at a time: both are CPU-bound and this box is shared.
stt_lock, tts_lock = asyncio.Lock(), asyncio.Lock()


def decode(data: bytes) -> np.ndarray:
    """Any container/codec the phone sends (mp4/aac, webm/opus, wav) -> 16 kHz mono float32."""
    p = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", "pipe:0", "-f", "f32le", "-ac", "1", "-ar", "16000", "pipe:1"],
        input=data, capture_output=True, timeout=60)
    if p.returncode != 0 or not p.stdout:
        raise HTTPException(400, "could not decode audio: " + p.stderr.decode(errors="replace")[-300:])
    return np.frombuffer(p.stdout, np.float32)


def encode(samples: np.ndarray, sr: int, fmt: str, tempo: float = 1.0) -> tuple[bytes, str]:
    buf = io.BytesIO()
    sf.write(buf, samples, sr, format="WAV", subtype="PCM_16")
    # tempo != 1: ffmpeg atempo changes speed without changing pitch (used for engines with no speed control)
    af = ["-af", f"atempo={tempo:.3f}"] if abs(tempo - 1.0) > 0.01 else []
    if fmt == "wav" and not af:
        return buf.getvalue(), "audio/wav"
    out = ["-f", "wav"] if fmt == "wav" else ["-f", "mp3", "-b:a", "64k"]
    p = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", "pipe:0", *af, *out, "pipe:1"],
        input=buf.getvalue(), capture_output=True, timeout=60)
    if p.returncode != 0:
        raise HTTPException(500, "mp3 encode failed")
    return p.stdout, "audio/wav" if fmt == "wav" else "audio/mpeg"


def transcribe(audio: np.ndarray) -> str:
    segs, _ = whisper.transcribe(audio, language="en", beam_size=1, vad_filter=True,
                                 initial_prompt=STT_PROMPT or None, condition_on_previous_text=False)
    return " ".join(s.text.strip() for s in segs).strip()


def synth(text: str, voice: str, speed: float) -> tuple[np.ndarray, int]:
    if TTS_ENGINE == "kokoro":
        return kokoro.create(text, voice=voice, speed=speed, lang="en-us")
    # Pocket has no speed control (ignored) and streams chunks; the whole utterance is returned here.
    st = _pocket_states.get(voice) or _pocket_states.setdefault(voice, pocket.get_state_for_audio_prompt(voice))
    chunks = [c.float().cpu().numpy().reshape(-1) for c in pocket.generate_audio_stream(st, text)]
    return np.concatenate(chunks), pocket.sample_rate


@app.get("/health")
def health():
    return {"ok": True, "tts_engine": TTS_ENGINE, "stt_model": STT_MODEL, "voice": TTS_VOICE, "voices": VOICES}


@app.post("/stt")
async def stt(req: Request):
    data = await req.body()
    if not data:
        raise HTTPException(400, "empty body")
    if len(data) > MAX_AUDIO_BYTES:
        raise HTTPException(413, "audio too large")
    t = time.time()
    audio = await asyncio.to_thread(decode, data)
    async with stt_lock:
        text = await asyncio.to_thread(transcribe, audio)
    return {"text": text, "audio_s": round(len(audio) / 16000, 2), "ms": int((time.time() - t) * 1000)}


class TtsReq(BaseModel):
    text: str
    voice: str | None = None
    speed: float = 1.0
    format: str = "mp3"


@app.post("/tts")
async def tts(r: TtsReq):
    text = r.text.strip()
    if not text:
        raise HTTPException(400, "empty text")
    if len(text) > MAX_TTS_CHARS:
        raise HTTPException(413, "text too long; send one sentence or paragraph at a time")
    voice = r.voice or TTS_VOICE
    if voice not in VOICES and TTS_ENGINE == "pocket":
        voice = TTS_VOICE  # the page may still send a stale Kokoro name such as af_heart
    if voice not in VOICES:
        raise HTTPException(400, f"unknown voice {voice}")
    if r.format not in ("mp3", "wav"):
        raise HTTPException(400, "format must be mp3 or wav")
    t = time.time()
    async with tts_lock:
        speed = min(max(r.speed, 0.5), 2.0)
        samples, sr = await asyncio.to_thread(synth, text, voice, speed)
    # Kokoro applies speed itself; Pocket cannot, so the speed is applied here as a pitch-preserving tempo change
    body, ctype = await asyncio.to_thread(encode, samples, sr, r.format, speed if TTS_ENGINE == "pocket" else 1.0)
    return Response(body, media_type=ctype, headers={
        "X-Audio-Seconds": f"{len(samples) / sr:.2f}", "X-Synth-Ms": str(int((time.time() - t) * 1000))})
