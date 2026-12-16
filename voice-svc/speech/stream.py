"""Streaming turn detection + transcription (the logic of app/engine/local_stt.py, moved here; behaviour unchanged).

Silero VAD (on the event loop: ~0.1 ms per 32 ms window) finds speech; `check_ms` into a pause, Smart Turn v3.2 scores
whether the turn is finished (last <= 8 s, 16 kHz) while Parakeet transcribes the utterance. Events (CONTRACT.md's
vendor-neutral turn events):

    speech starts (voiced for start_ms)                    -> speech_started
    every interim_s of ongoing speech (optional)           -> interim {text}
    pause >= check_ms, turn prob >= turn_high              -> end {text, reason: "turn"}
    pause >= check_ms, turn_low <= p < turn_high           -> eager_end {text}
    then pause reaches end_ms                              -> end {text, reason: "silence"}
    or speech restarts after an eager end                  -> resumed
    pause reaches end_ms with p < turn_low                 -> end {text, reason: "silence"}
    an utterance that transcribes to nothing (noise)       -> resumed {reason: "noise"} (withdraws an eager reply)

Works at 8 kHz (phone; 256-sample windows) or 16 kHz (browser; 512). Inference is handed in as two coroutines
(`stt(fn, *args)`, `turn(fn, *args)`) so the server can run it on its pools at the stream's priority.
"""
from __future__ import annotations

import asyncio
import time
from dataclasses import asdict, dataclass
from typing import Awaitable, Callable

import numpy as np
import soxr


@dataclass
class LocalParams:
    vad_threshold: float = 0.5
    end_vad_threshold: float = 0.85 # inside an utterance, below this counts as pause (higher = pause seen sooner,
                                    # cutting Silero's ~250 ms hangover)
    start_ms: int = 96          # speech this long before speech_started
    check_ms: int = 200         # pause before the Smart Turn check
    end_ms: int = 800           # pause that ends a turn regardless of Smart Turn
    turn_high: float = 0.9      # >= : end at the check
    turn_low: float = 0.5       # [low, high): eager end at the check, end at end_ms
    interim_s: float = 1.0      # 0 = no interim transcripts
    preroll_ms: int = 1000
    max_utt_s: float = 30.0
    energy_ratio: float = 3.0     # also voiced if frame RMS >= ratio x noise floor (0 = Silero only)
    energy_min_prob: float = 0.02 # ... and Silero gives at least this
    energy_abs_min: float = 0.01  # ... and RMS is at least this (about -40 dBFS)
    pause_level_ratio: float = 0.1  # in an utterance, a window this far below the speech level (-20 dB) and
    pause_floor_ratio: float = 2.0  # under this x the noise floor is a pause even if Silero (whose state lags
                                    # ~300 ms behind the end of speech) still says speech; 0 = off
    context_s: float = 2.0        # a turn starting this soon after the last one is transcribed with its audio
                                  # in front (0 = off), which helps short fragments ("five five five")

    @classmethod
    def from_cfg(cls, cfg) -> "LocalParams":
        """From voice-core's config.toml `[stt] local_*` keys."""
        p = cls()
        for k in p.__dataclass_fields__:
            v = cfg.get("stt", f"local_{k}", None)
            if v is not None:
                setattr(p, k, type(getattr(p, k))(v))
        return p

    @classmethod
    def from_dict(cls, d: dict | None) -> "LocalParams":
        p = cls()
        for k, v in (d or {}).items():
            if k in p.__dataclass_fields__ and v is not None:
                setattr(p, k, type(getattr(p, k))(v))
        return p

    def to_dict(self) -> dict:
        return asdict(self)


Emit = Callable[[dict], Awaitable[None]]


class TurnStream:
    def __init__(self, *, rate: int, params: LocalParams, vad, transcribe, turn_prob,
                 stt: Callable[..., Awaitable], turn: Callable[..., Awaitable], emit: Emit, eager: bool = True):
        if rate not in (8000, 16000):
            raise ValueError("rate must be 8000 or 16000")
        self.sr = rate
        self.win = 256 if rate == 8000 else 512        # Silero's window: 32 ms
        self.win_ms = self.win * 1000 // rate
        self.p = params
        self.eager = eager
        self.vad = vad
        self._transcribe, self._turn_prob = transcribe, turn_prob
        self._stt, self._turn, self.emit = stt, turn, emit
        self._win = np.zeros(0, np.float32)
        self._pre: list[np.ndarray] = []         # pre-roll windows while silent
        self._utt: list[np.ndarray] = []         # current utterance (at self.sr)
        self._speaking = False                   # inside an utterance (incl. its pauses)
        self._voiced_run = 0                     # consecutive voiced windows (before start)
        self._silence_ms = 0                     # pause length inside an utterance
        self._checked = False                    # Smart Turn check done for this pause
        self._eager_sent = False
        self._eager_text = ""
        self._seq = 0                            # bumps when speech restarts (stale inference guard)
        self._last_interim = 0.0
        self._busy_interim = False
        self._floor = 0.0                        # noise floor (RMS) estimate
        self._level = 0.0                        # speech level (RMS) estimate
        self._prev_a16 = np.zeros(0, np.float32) # last finished utterance, for context carry
        self._prev_text = ""
        self._prev_end_t = 0.0
        self.tasks: set[asyncio.Task] = set()
        self.closed = False
        self.stats = {"checks": 0, "ends_by_turn": 0, "ends_by_silence": 0, "eagers": 0, "resumed": 0,
                      "infer_ms": [], "context_used": 0}

    # ------------------------------------------------------------------ input
    def _spawn(self, coro) -> None:
        t = asyncio.create_task(coro)
        self.tasks.add(t)
        t.add_done_callback(self.tasks.discard)

    async def _send(self, ev: dict) -> None:
        if not self.closed:
            await self.emit(ev)

    async def feed(self, x: np.ndarray) -> None:
        """Float32 samples at self.sr, any length."""
        self._win = np.concatenate([self._win, x]) if len(self._win) else np.asarray(x, np.float32)
        while len(self._win) >= self.win:
            w, self._win = self._win[:self.win], self._win[self.win:]
            prob = float(np.ravel(self.vad(w, self.sr))[0])
            await self._window(w, self._voiced(w, prob))

    async def flush(self) -> None:
        """End the current utterance now (the client knows the speaker is done, e.g. a mute tap)."""
        await self._finish("flush")

    async def close(self) -> None:
        self.closed = True
        for t in list(self.tasks):
            t.cancel()

    def _voiced(self, w: np.ndarray, prob: float) -> bool:
        """Silero, or (when a voice is too faint/noisy for Silero) clear energy above the line's noise floor."""
        rms = float(np.sqrt(np.mean(w * w)))
        p = self.p
        if self._speaking and p.pause_level_ratio and self._level > 0 and \
                rms < max(p.pause_level_ratio * self._level, p.pause_floor_ratio * self._floor):
            return False                         # quiet: a pause, whatever Silero's lagging state says
        v = self._voiced_prob(rms, prob)
        if v:
            self._level = rms if self._level == 0 else 0.95 * self._level + 0.05 * max(rms, self._level * 0.5)
        return v

    def _voiced_prob(self, rms: float, prob: float) -> bool:
        # in an utterance, Silero between vad_threshold and end_vad_threshold (its hangover) counts as speech only
        # if the energy test below agrees
        thr = self.p.end_vad_threshold if self._speaking else self.p.vad_threshold
        if prob >= thr:
            return True
        if prob < 0.3:  # adapt the noise floor on non-speech windows (fast down, slow up)
            self._floor = rms if self._floor == 0 else (0.7 * self._floor + 0.3 * rms if rms < self._floor
                                                         else 0.98 * self._floor + 0.02 * rms)
        r = self.p.energy_ratio
        return bool(r and self._floor > 0 and rms >= max(r * self._floor, self.p.energy_abs_min)
                    and prob >= self.p.energy_min_prob)

    async def _window(self, w: np.ndarray, voiced: bool) -> None:
        p = self.p
        win_ms = self.win_ms
        if not self._speaking:
            self._pre.append(w)
            keep = max(1, (p.preroll_ms + p.start_ms) // win_ms)
            if len(self._pre) > keep:
                self._pre = self._pre[-keep:]
            self._voiced_run = self._voiced_run + 1 if voiced else 0
            if self._voiced_run * win_ms >= p.start_ms:
                self._speaking = True
                self._utt = list(self._pre)
                self._pre = []
                self._silence_ms = 0
                self._checked = self._eager_sent = False
                self._last_interim = time.time()
                self._seq += 1
                await self._send({"type": "speech_started", "t": int(time.time() * 1000)})
            return
        # inside an utterance
        self._utt.append(w)
        if len(self._utt) * win_ms > p.max_utt_s * 1000:
            await self._finish("max length")
            return
        if voiced:
            if self._silence_ms >= win_ms * 2:   # speech restarted after a real pause
                self._seq += 1
                if self._eager_sent:
                    self._eager_sent = False
                    self.stats["resumed"] += 1
                    await self._send({"type": "resumed"})
                self._checked = False
            self._silence_ms = 0
            if p.interim_s and not self._busy_interim and time.time() - self._last_interim >= p.interim_s:
                self._last_interim = time.time()
                self._busy_interim = True
                self._spawn(self._interim(self._seq))
            return
        self._silence_ms += win_ms
        if not self._checked and self._silence_ms >= p.check_ms:
            self._checked = True
            self._spawn(self._check(self._seq))
        elif self._silence_ms >= p.end_ms:
            await self._finish("silence")

    # ------------------------------------------------------------------ inference
    def _audio16(self) -> np.ndarray:
        a = np.concatenate(self._utt) if self._utt else np.zeros(0, np.float32)
        if self.sr == 16000 or not len(a):
            return a.astype(np.float32, copy=False)
        return soxr.resample(a, self.sr, 16000).astype(np.float32)

    async def _interim(self, seq: int) -> None:
        try:
            t0 = time.monotonic()
            text = await self._stt(self._transcribe, self._audio16())
            self.stats["infer_ms"].append(int((time.monotonic() - t0) * 1000))
            if seq == self._seq and self._speaking and text:
                await self._send({"type": "interim", "text": text})
        finally:
            self._busy_interim = False

    def _transcribe_ctx(self, a16: np.ndarray, prev_a16: np.ndarray, prev_text: str, use_ctx: bool) -> str:
        """Transcribe, with the previous utterance in front when this one follows it closely; returns only the
        new words (falls back to a plain transcription if the prefix can't be matched). Runs in a pool thread."""
        if not use_ctx:
            return self._transcribe(a16)
        prev = prev_a16[-4 * 16000:]
        full = self._transcribe(np.concatenate([prev, np.zeros(3200, np.float32), a16]))
        pw = [w.strip(".,?!").lower() for w in prev_text.split()]
        fw = full.split()
        k = len(pw)
        head = [w.strip(".,?!").lower() for w in fw[:k]]
        if k and len(fw) > k and sum(a == b for a, b in zip(head, pw)) >= 0.6 * k:
            self.stats["context_used"] += 1
            return " ".join(fw[k:])
        return self._transcribe(a16)

    def _ctx_args(self, a16: np.ndarray) -> tuple:
        p = self.p
        use = bool(p.context_s and self._prev_text and time.time() - self._prev_end_t <= p.context_s)
        return a16, self._prev_a16, self._prev_text, use

    async def _check(self, seq: int) -> None:
        a16 = self._audio16()
        self.stats["checks"] += 1
        pf = asyncio.ensure_future(self._turn(self._turn_prob, a16))
        tf = asyncio.ensure_future(self._stt(self._transcribe_ctx, *self._ctx_args(a16)))
        t0 = time.monotonic()
        try:
            prob = await pf
            if seq != self._seq or not self._speaking:
                return
            if prob < self.p.turn_low:
                return                                   # wait for more speech, or the full pause
            text = await tf
        finally:
            if not tf.done():
                tf.add_done_callback(lambda f: f.exception() if not f.cancelled() else None)
        self.stats["infer_ms"].append(int((time.monotonic() - t0) * 1000))
        if seq != self._seq or not self._speaking:
            return                                   # speech restarted meanwhile: stale
        if not text:
            return
        if prob >= self.p.turn_high:
            self.stats["ends_by_turn"] += 1
            await self._finish("turn", text, prob)
        elif self.eager and not self._eager_sent:
            self._eager_sent, self._eager_text = True, text
            self.stats["eagers"] += 1
            await self._send({"type": "eager_end", "text": text, "turn": round(prob, 3)})

    async def _finish(self, why: str, text: str | None = None, prob: float | None = None) -> None:
        if not self._speaking:
            return
        self._speaking = False
        seq = self._seq
        utt = self._audio16()
        ctx = self._ctx_args(utt)
        self._utt, self._pre = [], []
        self._voiced_run = 0
        self._seq += 1
        if text is None:
            if why == "silence":
                self.stats["ends_by_silence"] += 1
            text = self._eager_text if (self._eager_sent and seq == self._seq - 1 and self._eager_text) else None
            if text is None:
                t0 = time.monotonic()
                text = await self._stt(self._transcribe_ctx, *ctx)
                self.stats["infer_ms"].append(int((time.monotonic() - t0) * 1000))
        self._eager_sent = False
        self._eager_text = ""
        if text:
            self._prev_a16, self._prev_text, self._prev_end_t = utt, text, time.time()
            ev = {"type": "end", "text": text, "reason": why}
            if prob is not None:
                ev["turn"] = round(prob, 3)
            await self._send(ev)
        else:
            await self._send({"type": "resumed", "reason": "noise"})  # noise only: withdraw any eager reply

    def snapshot(self) -> dict:
        s = dict(self.stats)
        im = s.pop("infer_ms")
        s["infer_ms_p50"] = int(np.median(im)) if im else None
        s["infer_n"] = len(im)
        return s
