"""First-audio latency, today's split services vs the speech service, alone and under contention.

    python -m tests.bench --calls http://127.0.0.1:8121 --voice http://127.0.0.1:8110 --label today
    python -m tests.bench --calls http://127.0.0.1:8131 --voice http://127.0.0.1:8131 --label new

Scenarios (each `--rounds` times, ms from request to first audio bytes):
  call       one call sentence over WS /tts (Kokoro, 8 kHz μ-law)
  voice      one voice-mode sentence over POST /tts/stream (Pocket, 24 kHz PCM)
  mixed      two calls + one voice sentence started at the same moment
  voice2     two voice sentences at once (voice-svc queues the second behind its lock)
  cut        a long voice stream cut after 300 ms: how soon the engine is free again (a new request's first audio)
"""
from __future__ import annotations

import argparse
import asyncio
import json
import statistics
import time

import httpx
from websockets.asyncio.client import connect

CALL = "Thanks, around seven thirty would be ideal, or anything up to eight thirty."
VOICE = "The backup finished at two in the morning and took about forty minutes."
LONG = ("Here is a much longer answer that goes on for a while, so that the speech engine has a lot of work to do "
        "and we can see whether cutting it off really frees the engine for the next request straight away.")


async def call_first(base: str, text=CALL) -> float:
    t0 = time.monotonic()
    async with connect(base.replace("http://", "ws://") + "/tts", max_size=None) as ws:
        await ws.send(json.dumps({"text": text, "id": "b", "voice": "af_heart", "engine": "kokoro",
                                  "priority": "call"}))
        first = None
        while True:
            m = await ws.recv()
            if isinstance(m, bytes):
                if first is None:
                    first = time.monotonic() - t0
                continue
            if json.loads(m).get("done"):
                return first * 1000


async def voice_first(c: httpx.AsyncClient, base: str, text=VOICE, cut_ms: int | None = None) -> float:
    t0 = time.monotonic()
    async with c.stream("POST", base + "/tts/stream", json={"text": text, "speed": 1.0}) as r:
        async for _ in r.aiter_bytes():
            first = (time.monotonic() - t0) * 1000
            if cut_ms is not None:
                await asyncio.sleep(cut_ms / 1000)
            break
    return first


def p(xs):
    xs = sorted(xs)
    return {"p50": round(statistics.median(xs)), "max": round(xs[-1]), "n": len(xs)}


async def main(a):
    out: dict = {}
    async with httpx.AsyncClient(timeout=60) as c:
        await call_first(a.calls)          # warm both
        await voice_first(c, a.voice)
        r = {"call": [], "voice": [], "mixed_call": [], "mixed_voice": [], "voice2": [], "after_cut": []}
        for _ in range(a.rounds):
            r["call"].append(await call_first(a.calls))
            await asyncio.sleep(0.3)
            r["voice"].append(await voice_first(c, a.voice))
            await asyncio.sleep(0.3)
            x = await asyncio.gather(call_first(a.calls), call_first(a.calls), voice_first(c, a.voice))
            r["mixed_call"] += x[:2]
            r["mixed_voice"].append(x[2])
            await asyncio.sleep(0.5)
            r["voice2"] += await asyncio.gather(voice_first(c, a.voice), voice_first(c, a.voice))
            await asyncio.sleep(0.5)
            await voice_first(c, a.voice, LONG, cut_ms=300)
            r["after_cut"].append(await voice_first(c, a.voice))
            await asyncio.sleep(0.5)
        out = {k: p(v) for k, v in r.items()}
    print(json.dumps({"label": a.label, **out}))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--calls", required=True)
    ap.add_argument("--voice", required=True)
    ap.add_argument("--label", default="")
    ap.add_argument("--rounds", type=int, default=5)
    asyncio.run(main(ap.parse_args()))
