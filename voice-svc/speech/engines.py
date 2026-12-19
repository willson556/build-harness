"""The models behind the speech service, each loaded once per process on first use (or at start if preloaded).

TTS engines share one interface: `stream(text, voice, speed, stop)` yields `(float32 samples, gap_ms)` pieces at
`sample_rate` as soon as they exist and returns early once `stop` (a threading.Event) is set. Pocket streams its own
80 ms chunks (and stops its worker thread on `stop`); Kokoro synthesizes clause by clause (`phone.split_pieces`, a
short first piece), so it streams too and a cut stops at the next clause.

STT: Parakeet-TDT 0.6B v2 int8 (sherpa-onnx; long clips cut near every 30 s). Smart Turn v3.2 (the old voice-svc's
feature code for `POST /turn`; the vendored Pipecat code, whisper_features.py, for the streaming detector, as each was
measured), and Silero VAD v6.2 (silero.py) for `WS /stt/stream`. Whisper was dropped (2026-12-16); Piper too
(nothing used it). Every model is downloaded and SHA-256-checked on first load (models.py).
"""
from __future__ import annotations

import os
import threading
import time
from pathlib import Path
from typing import Iterator

import numpy as np

from . import models
from .phone import split_pieces
from .settings import POCKET_VOICES, Settings

SENT_GAP_MS = 120    # silence after a sentence end (Kokoro); clause pieces get a short one
CLAUSE_GAP_MS = 30


class UnknownVoice(ValueError):
    pass


class TTSEngine:
    name = ""
    sample_rate = 24000
    native_speed = True        # False: speed is applied afterwards (ffmpeg atempo), as voice-svc does for Pocket
    load_s = 0.0

    def __init__(self, default_voice: str):
        self.default_voice = default_voice

    def voices(self) -> list[str]:
        raise NotImplementedError

    def resolve(self, voice: str | None, lenient: bool) -> str:
        """voice-svc's rule: unknown names fall back to the default under Pocket (a stale Kokoro name from the
        page), else they are an error. `lenient` (the phone socket) always falls back."""
        v = voice or self.default_voice
        if v in self.voices():
            return v
        if lenient or self.name == "pocket":
            return self.default_voice
        raise UnknownVoice(f"unknown voice {v}")

    def stream(self, text: str, voice: str, speed: float, stop: threading.Event) -> Iterator[tuple[np.ndarray, int]]:
        raise NotImplementedError

    def warm(self) -> None:
        for _ in self.stream("Hello, one moment please.", self.default_voice, 1.0, threading.Event()):
            pass


class PocketEngine(TTSEngine):
    name = "pocket"
    native_speed = False

    def __init__(self, default_voice: str, threads: int = 4, download: bool = True):
        super().__init__(default_voice or "alba")
        self.download = download
        t0 = time.monotonic()
        import torch
        from pocket_tts import TTSModel
        torch.set_num_threads(threads)
        self.model = TTSModel.load_model()
        self.sample_rate = self.model.sample_rate
        self._states: dict = {}
        self._state_lock = threading.Lock()
        self.load_s = time.monotonic() - t0

    def voices(self) -> list[str]:
        return POCKET_VOICES

    def _state(self, voice: str):
        st = self._states.get(voice)
        if st is not None:
            return st
        local = models.ensure_pocket_voice(voice, self.download)    # the voice's pinned file (first use; its own lock)
        with self._state_lock:
            st = self._states.get(voice)
            if st is None:      # a shipped voice loads from its own file (a Path ending .safetensors), a stock one by name
                st = self._states[voice] = self.model.get_state_for_audio_prompt(local if local is not None else voice)
            return st

    def stream(self, text, voice, speed, stop):
        st = self._state(voice)
        # copy_state (the default) deep-copies the voice state per generation, so concurrent generations on one model
        # do not share mutable state; stop= also ends Pocket's own generation thread (voice-svc's fix)
        for c in self.model.generate_audio_stream(st, text, stop=stop):
            if stop.is_set():
                return
            yield c.float().cpu().numpy().reshape(-1), 0


class KokoroEngine(TTSEngine):
    name = "kokoro"

    def __init__(self, default_voice: str, model: Path, voices: Path, threads: int = 6):
        super().__init__(default_voice or "af_heart")
        t0 = time.monotonic()
        import onnxruntime as ort
        from kokoro_onnx import Kokoro
        so = ort.SessionOptions()
        so.intra_op_num_threads = threads
        so.inter_op_num_threads = 1
        sess = ort.InferenceSession(str(model), sess_options=so, providers=["CPUExecutionProvider"])
        self._k = Kokoro.from_session(sess, str(voices))
        self._voices = sorted(self._k.get_voices())
        self.sample_rate = 24000
        self.load_s = time.monotonic() - t0

    def voices(self):
        return self._voices

    def stream(self, text, voice, speed, stop):
        for piece, ends in split_pieces(text):
            if stop.is_set():
                return
            s, sr = self._k.create(piece, voice=voice, speed=speed, lang="en-us")
            if stop.is_set():
                return
            yield np.asarray(s, np.float32).reshape(-1), (SENT_GAP_MS if ends else CLAUSE_GAP_MS)


def kokoro_voice_names(voices: Path) -> list[str]:
    """The voice list without loading the model (for /health under TTS_ENGINE=kokoro before first use)."""
    try:
        with np.load(str(voices)) as z:
            return sorted(z.files)
    except Exception:  # noqa: BLE001
        return []



# ---------------------------------------------------------------------------------------------------------- STT

PARAKEET_MAX_S = 30  # longer clips are cut at their quietest moment near every 30 s (attention cost grows with length)


def parakeet_pieces(audio: np.ndarray) -> list[np.ndarray]:
    sr, out, start = 16000, [], 0
    while len(audio) - start > PARAKEET_MAX_S * sr * 1.3:
        lo, hi = start + 22 * sr, start + PARAKEET_MAX_S * sr
        frames = audio[lo:hi][: (hi - lo) // 1600 * 1600].reshape(-1, 1600)  # 100 ms frames
        cut = lo + int(np.argmin((frames ** 2).mean(1))) * 1600 + 800
        out.append(audio[start:cut])
        start = cut
    out.append(audio[start:])
    return out


class Parakeet:
    name = "parakeet"

    def __init__(self, model_dir: Path, threads: int = 8):
        t0 = time.monotonic()
        import sherpa_onnx
        self.asr = sherpa_onnx.OfflineRecognizer.from_transducer(
            encoder=str(model_dir / "encoder.int8.onnx"), decoder=str(model_dir / "decoder.int8.onnx"),
            joiner=str(model_dir / "joiner.int8.onnx"), tokens=str(model_dir / "tokens.txt"),
            num_threads=threads, model_type="nemo_transducer", decoding_method="greedy_search")
        self.model_name = model_dir.name
        self.load_s = time.monotonic() - t0

    def decode(self, a16: np.ndarray):
        """One decode -> the recognizer's result (text, tokens, timestamps, durations). Parakeet now and then returns
        nothing for a clip that has speech (the same audio every time; ~1-3 % of 2-18 s meeting slices, 2026-12-16 review):
        such a clip is decoded once more with 0.3 s of silence after it, which brings the words back. The padding is at the
        end, so times are unchanged."""
        r = self._decode(a16)
        if not r.tokens and len(a16) >= 1600 and float(np.sqrt((a16 ** 2).mean())) >= 1e-4:
            r2 = self._decode(np.concatenate([a16, np.zeros(4800, np.float32)]))
            if r2.tokens:
                return r2
        return r

    def _decode(self, a16: np.ndarray):
        st = self.asr.create_stream()
        st.accept_waveform(16000, a16)
        self.asr.decode_stream(st)
        return st.result

    def _one(self, a16: np.ndarray) -> str:
        return self.decode(a16).text.strip()

    def transcribe(self, audio: np.ndarray) -> str:
        """/stt: silence (or < 0.1 s) is "", long clips are cut near every 30 s."""
        if len(audio) < 1600 or float(np.sqrt((audio ** 2).mean())) < 1e-4:
            return ""
        texts = [self._one(p) for p in parakeet_pieces(audio)]
        return " ".join(t for t in texts if t).strip()

    def transcribe_short(self, a16: np.ndarray) -> str:
        """The streaming detector's transcription (one utterance, no cutting), as app/engine/local_stt did."""
        if len(a16) < 1600 or float(np.sqrt((a16 ** 2).mean())) < 1e-4:
            return ""
        return self._one(a16)

    def warm(self) -> None:
        self._one(np.zeros(16000, np.float32) + 1e-3 * np.random.randn(16000).astype(np.float32))



class SmartTurn:
    name = "turn"

    def __init__(self, path: Path):
        t0 = time.monotonic()
        import onnxruntime as ort
        from . import whisper_features as wf
        so = ort.SessionOptions()
        so.inter_op_num_threads = 1
        so.intra_op_num_threads = 2
        self.sess = ort.InferenceSession(str(path), sess_options=so, providers=["CPUExecutionProvider"])
        self._mel = wf._MEL_FILTERS.T.astype(np.float32)       # (80, 201), the same Slaney filters faster-whisper has
        self._win = np.hanning(401)[:-1].astype(np.float32)
        self._pipecat = wf.compute_whisper_log_mel_features
        self.model_name = path.name
        self.load_s = time.monotonic() - t0

    def prob(self, audio: np.ndarray) -> float | None:
        """voice-svc's POST /turn: P(finished) for 16 kHz audio ending in the pause; Whisper log-mel over the last
        8 s, zero-padded at the front, normalized over the padded clip. None under 0.1 s."""
        if len(audio) < 1600:
            return None
        n = 8 * 16000
        a = audio[-n:].astype(np.float32)
        a = np.pad(a, (n - len(a), 0))
        a = (a - a.mean()) / np.sqrt(a.var() + 1e-7)
        fr = np.lib.stride_tricks.sliding_window_view(np.pad(a, 200, mode="reflect"), 400)[::160][:800]
        power = np.abs(np.fft.rfft(fr * self._win, axis=1)) ** 2
        lg = np.log10(np.maximum(self._mel @ power.T, 1e-10))
        lg = np.maximum(lg, lg.max() - 8.0)
        feats = ((lg + 4.0) / 4.0)[None].astype(np.float32)
        return round(float(self.sess.run(None, {"input_features": feats})[0].ravel()[0]), 3)

    def prob_stream(self, a16: np.ndarray) -> float:
        """The streaming detector's score (whisper_features.py, Pipecat's code), as voice-core's local STT measured it."""
        n = 8 * 16000
        a = a16[-n:].astype(np.float32)
        if len(a) < n:
            a = np.pad(a, (n - len(a), 0))
        feats = self._pipecat(a, do_normalize=True)[None].astype(np.float32)
        return float(np.ravel(self.sess.run(None, {"input_features": feats})[0])[0])

    def warm(self) -> None:
        self.prob(np.zeros(16000, np.float32))


def new_silero(path: str):
    """One Silero model per stream (it is stateful)."""
    from .silero import Silero
    return Silero(path)


def build(name: str, s: Settings):
    """Load one engine by name (blocking): its pinned files first (downloaded on first use, models.py)."""
    os.environ.setdefault("HF_HOME", str(s.models / "hf"))   # Pocket's weights and voices (before huggingface_hub loads)
    models.ensure(name, s)
    if name == "pocket":
        return PocketEngine(s.default_voice("pocket"), s.tts_threads, s.download)
    if name == "kokoro":
        return KokoroEngine(s.default_voice("kokoro"), s.kokoro_model, s.kokoro_voices, s.kokoro_threads)
    if name == "chatterbox":
        from .addon import chatterbox_engine
        return chatterbox_engine(s)
    if name == "parakeet":
        return Parakeet(s.parakeet_dir, s.stt_threads)
    if name == "turn":
        if not s.turn_model.exists():
            raise FileNotFoundError(str(s.turn_model))
        return SmartTurn(s.turn_model)
    if name == "silero":
        if not s.silero_model.exists():
            raise FileNotFoundError(str(s.silero_model))
        return str(s.silero_model)
    raise ValueError(f"unknown engine {name}")
