"""Phone audio and text pieces: G.711 μ-law (numpy; `audioop` is gone in Python 3.13), telephone shaping, the 20 ms
frame aligner, and `split_pieces` (sentence/clause pieces with a short first one, so first audio arrives early).
From voice-core's app/tts (audio.py, engines.py), moved here with the speech service (2026-12-16).
"""
from __future__ import annotations

import io
import re
import wave

import numpy as np
FRAME_BYTES = 160          # 20 ms of 8 kHz μ-law
MULAW_SILENCE = 0xFF       # μ-law encoding of 0
_BIAS = 0x84
_CLIP = 32635


def mulaw_encode(pcm16: np.ndarray) -> bytes:
    """G.711 μ-law encode int16 samples -> bytes."""
    x = np.asarray(pcm16, dtype=np.int32)
    sign = np.where(x < 0, 0x80, 0)
    x = np.minimum(np.abs(x), _CLIP) + _BIAS
    exp = np.clip(np.floor(np.log2(x)).astype(np.int32) - 7, 0, 7)   # highest set bit among bits 7..14
    mant = (x >> (exp + 3)) & 0x0F
    return (~(sign | (exp << 4) | mant) & 0xFF).astype(np.uint8).tobytes()


def mulaw_decode(data: bytes) -> np.ndarray:
    """G.711 μ-law decode bytes -> int16 samples."""
    u = ~np.frombuffer(data, dtype=np.uint8).astype(np.int32) & 0xFF
    exp = (u >> 4) & 0x07
    mant = u & 0x0F
    mag = (((mant << 3) + _BIAS) << exp) - _BIAS
    return np.where((u & 0x80) != 0, -mag, mag).astype(np.int16)


def to_float(samples) -> np.ndarray:
    a = np.asarray(samples)
    if a.dtype == np.int16:
        return a.astype(np.float32) / 32768.0
    return a.astype(np.float32, copy=False).reshape(-1)


class Shaper:
    """Per-request telephone shaping of 8 kHz float audio: optional 300-3400 Hz band-limit (filter state carried
    across pieces), then level normalisation towards a target RMS with a soft limiter so it never clips."""

    def __init__(self, bandlimit: bool = True, target_rms: float = 0.10, max_gain: float = 3.0):
        self.target_rms = target_rms
        self.max_gain = max_gain
        self._sos = None
        self._zi = None
        if bandlimit:
            from scipy.signal import butter
            self._sos = butter(2, [300, 3400], btype="bandpass", fs=8000, output="sos")

    def __call__(self, x: np.ndarray) -> np.ndarray:
        if x.size == 0:
            return x
        if self._sos is not None:
            from scipy.signal import sosfilt, sosfilt_zi
            if self._zi is None:
                self._zi = sosfilt_zi(self._sos) * x[0]
            x, self._zi = sosfilt(self._sos, x, zi=self._zi)
            x = x.astype(np.float32)
        rms = float(np.sqrt(np.mean(x * x))) + 1e-9
        gain = min(self.max_gain, max(0.5, self.target_rms / rms)) if rms > 1e-4 else 1.0
        x = x * gain
        a = np.abs(x)   # soft limiter: linear below 0.7, tanh knee above, ceiling 0.95
        x = np.where(a > 0.7, np.sign(x) * (0.7 + 0.25 * np.tanh((a - 0.7) / 0.25)), x)
        return x.astype(np.float32)


def to_mulaw(x: np.ndarray) -> bytes:
    return mulaw_encode(np.clip(np.round(x * 32767.0), -32768, 32767).astype(np.int16))


def mulaw_to_wav16(data: bytes) -> bytes:
    """μ-law 8 kHz -> a playable 16-bit mono WAV (for listening samples)."""
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(8000)
        w.writeframes(mulaw_decode(data).tobytes())
    return buf.getvalue()


class FrameAligner:
    """Holds back partial frames so every chunk sent is a multiple of 160 bytes."""

    def __init__(self):
        self._buf = b""

    def push(self, data: bytes) -> bytes:
        self._buf += data
        n = len(self._buf) - len(self._buf) % FRAME_BYTES
        out, self._buf = self._buf[:n], self._buf[n:]
        return out

    def flush(self) -> bytes:
        if not self._buf:
            return b""
        pad = (-len(self._buf)) % FRAME_BYTES
        out = self._buf + bytes([MULAW_SILENCE]) * pad
        self._buf = b""
        return out


_SENT = re.compile(r"(?<=[.!?])\s+")
_CLAUSE = re.compile(r"(?<=[,;:])\s+|\s+(?:—|--)\s+")


def split_pieces(text: str, first_min_words: int = 3, min_words: int = 5, max_words: int = 18) -> list[tuple[str, bool]]:
    """Split text at sentence and clause boundaries into pieces to synthesize and stream one by one.
    Returns [(piece, ends_sentence)]. Short clauses are merged forward so pieces are not tiny (prosody suffers);
    the first piece may be as short as `first_min_words` so first audio arrives early."""
    text = " ".join(text.split())
    if not text:
        return []
    out: list[tuple[str, bool]] = []
    for sent in _SENT.split(text):
        clauses = [c for c in _CLAUSE.split(sent) if c.strip()]
        cur: list[str] = []
        for i, c in enumerate(clauses):
            cur.append(c)
            n = sum(len(x.split()) for x in cur)
            need = first_min_words if not out else min_words
            if n >= need and i < len(clauses) - 1:
                out.append((" ".join(cur), False))
                cur = []
        if cur:
            tail = " ".join(cur)
            if out and not out[-1][1] and len(tail.split()) < 3:   # no 1-2 word orphan
                out[-1] = (out[-1][0] + " " + tail, True)
            else:
                out.append((tail, True))
    final: list[tuple[str, bool]] = []
    for p, e in out:       # a very long unbroken clause: cut on word count
        w = p.split()
        if len(w) <= max_words * 2:
            final.append((p, e))
            continue
        chunks = [" ".join(w[i:i + max_words]) for i in range(0, len(w), max_words)]
        final += [(c, False) for c in chunks[:-1]] + [(chunks[-1], e)]
    return final
