"""Audio in and out of the speech service.

In: `decode()` is voice-svc's (16 kHz mono WAV read directly, anything else through ffmpeg), and `Decoder` turns a raw
stream of 8/16 kHz PCM16 or μ-law into float32. Out: `encode_whole()` is voice-svc's mp3/wav encoder (ffmpeg, with
`atempo` for engines without their own speed control); `OutStream` converts an engine's float chunks into the
requested rate and format piece by piece (soxr streaming resampler, optional telephone shaping at 8 kHz, PCM16 or
μ-law). μ-law, shaping and the 20 ms frame aligner are in phone.py.
"""
from __future__ import annotations

import io
import os
import subprocess
import threading

import numpy as np
import soundfile as sf
import soxr

from .phone import FRAME_BYTES, MULAW_SILENCE, FrameAligner, Shaper, mulaw_decode, mulaw_encode  # noqa: F401

RATES = (8000, 16000, 24000)
STREAM_FORMATS = ("pcm16", "mulaw")
WHOLE_FORMATS = ("mp3", "wav", "pcm16", "mulaw")


class DecodeError(Exception):
    pass


def decode(data: bytes, rate: int = 16000, max_s: float | None = None) -> np.ndarray:
    """Any container/codec (mp4/aac, webm/opus, wav) -> mono float32 at `rate` (16 kHz: same as voice-svc); at most
    `max_s` seconds (a short compressed file can expand to minutes of float32)."""
    lim = ["-t", f"{max_s:g}"] if max_s else []
    if data[:4] == b"RIFF" and rate == 16000 and not max_s:  # build's pages send 16 kHz mono WAV: read it directly (spawning ffmpeg costs ~40 ms)
        try:
            a, sr = sf.read(io.BytesIO(data), dtype="float32", always_2d=True)
            if sr == 16000 and a.shape[1] == 1:
                return a[:, 0]
        except Exception:  # noqa: BLE001  (anything odd goes through ffmpeg as before)
            pass
    p = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", "pipe:0", *lim, "-f", "f32le", "-ac", "1", "-ar", str(rate), "pipe:1"],
        input=data, capture_output=True, timeout=60)
    if p.returncode != 0 or not p.stdout:
        p2 = _decode_file(data, rate, lim)  # an MP4/M4A with its index at the end cannot be read from a pipe
        if p2 is not None:
            return p2
        raise DecodeError("could not decode audio: " + p.stderr.decode(errors="replace")[-300:])
    return np.frombuffer(p.stdout, np.float32)


def _decode_file(data: bytes, rate: int, lim: list[str]) -> np.ndarray | None:
    import tempfile
    with tempfile.NamedTemporaryFile(suffix=".bin") as f:
        f.write(data)
        f.flush()
        p = subprocess.run(["ffmpeg", "-v", "error", "-i", f.name, *lim, "-f", "f32le", "-ac", "1", "-ar", str(rate),
                            "pipe:1"], capture_output=True, timeout=60)
    return np.frombuffer(p.stdout, np.float32) if p.returncode == 0 and p.stdout else None


def pcm16(x: np.ndarray) -> bytes:
    return (np.clip(x, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()


def to_mulaw_bytes(x: np.ndarray) -> bytes:
    return mulaw_encode(np.clip(np.round(x * 32767.0), -32768, 32767).astype(np.int16))


class EncodeError(Exception):
    pass


def encode_whole(samples: np.ndarray, sr: int, fmt: str, tempo: float = 1.0) -> tuple[bytes, str]:
    """voice-svc's encoder (mp3 64 kbps or 16-bit WAV, ffmpeg atempo when tempo != 1)."""
    buf = io.BytesIO()
    sf.write(buf, samples, sr, format="WAV", subtype="PCM_16")
    af = ["-af", f"atempo={tempo:.3f}"] if abs(tempo - 1.0) > 0.01 else []
    if fmt == "wav" and not af:
        return buf.getvalue(), "audio/wav"
    out = ["-f", "wav"] if fmt == "wav" else ["-f", "mp3", "-b:a", "64k"]
    p = subprocess.run(["ffmpeg", "-v", "error", "-i", "pipe:0", *af, *out, "pipe:1"],
                       input=buf.getvalue(), capture_output=True, timeout=60)
    if p.returncode != 0:
        raise EncodeError("mp3 encode failed")
    return p.stdout, "audio/wav" if fmt == "wav" else "audio/mpeg"


def tempo_whole(samples: np.ndarray, sr: int, tempo: float) -> np.ndarray:
    """A pitch-keeping tempo change of a whole clip (ffmpeg atempo), for the raw formats."""
    if abs(tempo - 1.0) <= 0.01 or not len(samples):
        return samples
    p = subprocess.run(["ffmpeg", "-v", "error", "-f", "f32le", "-ar", str(sr), "-ac", "1", "-i", "pipe:0",
                        "-af", f"atempo={tempo:.3f}", "-f", "f32le", "-ar", str(sr), "-ac", "1", "pipe:1"],
                       input=samples.astype(np.float32).tobytes(), capture_output=True, timeout=60)
    if p.returncode != 0:
        raise EncodeError("tempo change failed")
    return np.frombuffer(p.stdout, np.float32)


class StreamTempo:
    """voice-svc's streaming tempo change: a long-lived ffmpeg atempo filter fed PCM16, read by a pump thread.
    write() from the producer thread; out(bytes) is called from the pump thread with s16le pieces."""

    def __init__(self, sr: int, tempo: float, out):
        self.ff = subprocess.Popen(
            ["ffmpeg", "-v", "error", "-fflags", "nobuffer", "-f", "s16le", "-ar", str(sr), "-ac", "1", "-i", "pipe:0",
             "-af", f"atempo={tempo:.3f}", "-flush_packets", "1", "-f", "s16le", "-ar", str(sr), "-ac", "1", "pipe:1"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, bufsize=0)

        def pump():
            while True:
                b = os.read(self.ff.stdout.fileno(), 8192)
                if not b:
                    break
                out(b)
        self.reader = threading.Thread(target=pump, daemon=True)
        self.reader.start()

    def write(self, b: bytes) -> bool:
        try:
            self.ff.stdin.write(b)
            return True
        except (BrokenPipeError, ValueError):
            return False

    def close(self, cut: bool) -> None:
        if cut:
            self.ff.kill()      # a cut: nothing more is wanted, do not wait for ffmpeg to flush
        try:
            self.ff.stdin.close()
        except OSError:
            pass
        self.reader.join(timeout=10)
        if self.ff.poll() is None:
            self.ff.kill()
            try:
                self.ff.wait(timeout=2)
            except Exception:  # noqa: BLE001
                pass


class _StreamShaper(Shaper):
    """phone.Shaper (300-3400 Hz band-limit with carried filter state, level normalisation, soft limiter),
    but the level is tracked across pieces: a whole clause (Kokoro/Piper, >= 0.5 s) sets it as before, short
    streamed chunks (Pocket's 80 ms) move it smoothly, so the gain does not pump from chunk to chunk."""

    def __init__(self, rate: int):
        super().__init__(bandlimit=(rate == 8000))
        self.rate = rate
        self._rms = 0.0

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
        if rms > 1e-4:
            whole = len(x) >= self.rate // 2
            self._rms = rms if (whole or self._rms == 0) else 0.8 * self._rms + 0.2 * rms
        gain = min(self.max_gain, max(0.5, self.target_rms / self._rms)) if self._rms > 1e-4 else 1.0
        x = x * gain
        a = np.abs(x)
        x = np.where(a > 0.7, np.sign(x) * (0.7 + 0.25 * np.tanh((a - 0.7) / 0.25)), x)
        return x.astype(np.float32)


class OutStream:
    """Float32 chunks at the engine's rate -> bytes in the requested rate/format, piece by piece.
    shape: telephone band-limit + level (only sensible at 8 kHz; the call path). align: whole 20 ms μ-law frames."""

    def __init__(self, src_sr: int, rate: int, fmt: str, shape: bool = False, align: bool = False):
        if fmt not in STREAM_FORMATS:
            raise ValueError(f"stream format must be one of {STREAM_FORMATS}")
        self.src_sr, self.rate, self.fmt = src_sr, rate, fmt
        self.rs = soxr.ResampleStream(src_sr, rate, 1, dtype="float32", quality="HQ") if src_sr != rate else None
        self.shaper = _StreamShaper(rate) if shape else None
        self.aligner = FrameAligner() if (align and fmt == "mulaw") else None
        self._odd = b""

    def _enc(self, y: np.ndarray) -> bytes:
        if self.shaper is not None and len(y):
            y = self.shaper(y)
        b = to_mulaw_bytes(y) if self.fmt == "mulaw" else pcm16(y)
        if self.aligner is not None:
            b = self.aligner.push(b)
        return b

    def push(self, x: np.ndarray) -> bytes:
        x = np.asarray(x, np.float32).reshape(-1)
        y = self.rs.resample_chunk(x) if self.rs is not None else x
        return self._enc(y)

    def flush(self) -> bytes:
        out = b""
        if self.rs is not None:
            y = self.rs.resample_chunk(np.zeros(0, np.float32), last=True)
            out += self._enc(y)
        if self.aligner is not None:
            out += self.aligner.flush()
        return out

    def silence(self, ms: int) -> bytes:
        """Silence in the output format (gaps between pieces), aligned like everything else."""
        n = self.rate * ms // 1000
        b = bytes([MULAW_SILENCE]) * n if self.fmt == "mulaw" else b"\x00\x00" * n
        return self.aligner.push(b) if self.aligner is not None else b


def convert_whole(samples: np.ndarray, src_sr: int, rate: int, fmt: str, shape: bool = False) -> bytes:
    """A whole clip to raw pcm16/mulaw at `rate` (POST /tts with a raw format)."""
    o = OutStream(src_sr, rate, fmt, shape=shape, align=(fmt == "mulaw"))
    return o.push(samples) + o.flush()


def resample(x: np.ndarray, sr: int, rate: int) -> np.ndarray:
    if sr == rate or not len(x):
        return x.astype(np.float32, copy=False)
    return soxr.resample(x.astype(np.float32, copy=False), sr, rate, quality="HQ")


def wav_bytes(samples: np.ndarray, sr: int) -> bytes:
    buf = io.BytesIO()
    sf.write(buf, samples, sr, format="WAV", subtype="PCM_16")
    return buf.getvalue()


class Decoder:
    """Raw streaming input (WS /stt/stream): PCM16 LE or μ-law bytes at 8/16 kHz -> float32 at the same rate."""

    def __init__(self, encoding: str):
        if encoding not in ("pcm16", "mulaw"):
            raise ValueError("encoding must be pcm16 or mulaw")
        self.encoding = encoding
        self._odd = b""

    def __call__(self, b: bytes) -> np.ndarray:
        if self.encoding == "mulaw":
            return mulaw_decode(b).astype(np.float32) / 32768.0
        b = self._odd + b
        n = len(b) - len(b) % 2
        self._odd = b[n:]
        return np.frombuffer(b[:n], dtype="<i2").astype(np.float32) / 32768.0
