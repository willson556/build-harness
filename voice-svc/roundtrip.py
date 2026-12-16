"""Voice round trip against a running speech service (the release gate's voice step, scripts/pkg-check.sh):

    python3 roundtrip.py http://127.0.0.1:8110        # stdlib only: runs in the image, or anywhere with python3

1. POST /tts (Pocket, WAV) makes a sentence; 2. POST /stt must read the same words back; 3. POST /turn must score the
end of the sentence (with a short pause after it) as finished; 4. POST /tts/stream must stream PCM. Prints one JSON line
with the timings; exit 0 only if every step passed.
"""
from __future__ import annotations

import io
import json
import re
import sys
import time
import urllib.request
import wave

SENTENCE = "The backup finished early this morning and took a little less than an hour."


def post(base: str, path: str, body: bytes, ctype: str, timeout: float = 120) -> tuple[bytes, dict]:
    req = urllib.request.Request(base + path, data=body, headers={"Content-Type": ctype}, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read(), dict(r.headers)


def words(t: str) -> list[str]:
    return re.sub(r"[^a-z0-9 ]", " ", t.lower()).split()


def wav16k(data: bytes, pause_s: float = 0.0) -> tuple[bytes, float]:
    """The service's 24 kHz WAV as 16 kHz mono 16-bit (naive resample is fine for a check), plus a trailing pause."""
    with wave.open(io.BytesIO(data)) as w:
        sr, n, frames = w.getframerate(), w.getnframes(), w.readframes(w.getnframes())
    import array
    a = array.array("h", frames)
    step = sr / 16000
    out = array.array("h", (a[int(i * step)] for i in range(int(n / step))))
    out.extend([0] * int(16000 * pause_s))
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16000)
        w.writeframes(out.tobytes())
    return buf.getvalue(), n / sr


def main(base: str) -> int:
    res: dict = {"ok": False}
    try:
        health = json.loads(urllib.request.urlopen(base + "/health", timeout=10).read())
        res["version"], res["stt"], res["tts"] = health.get("version"), health.get("stt_model"), health.get("tts_engine")
        t = time.monotonic()
        audio, _ = post(base, "/tts", json.dumps({"text": SENTENCE, "format": "wav"}).encode(), "application/json")
        res["tts_ms"] = int((time.monotonic() - t) * 1000)
        clip, secs = wav16k(audio, 0.6)
        res["audio_s"] = round(secs, 2)
        t = time.monotonic()
        heard = json.loads(post(base, "/stt", clip, "audio/wav")[0])["text"]
        res["stt_ms"] = int((time.monotonic() - t) * 1000)
        res["heard"] = heard
        want, got = words(SENTENCE), words(heard)
        miss = sum(1 for w in want if w not in got)
        res["stt_ok"] = miss <= 1
        t = time.monotonic()
        turn = json.loads(post(base, "/turn", clip, "audio/wav")[0])["turn"]
        res["turn_ms"] = int((time.monotonic() - t) * 1000)
        res["turn"] = turn
        res["turn_ok"] = turn >= 0.5
        t = time.monotonic()
        req = urllib.request.Request(base + "/tts/stream", data=json.dumps({"text": SENTENCE}).encode(),
                                     headers={"Content-Type": "application/json"}, method="POST")
        with urllib.request.urlopen(req, timeout=120) as r:
            first = r.read(4800)
            res["stream_first_ms"] = int((time.monotonic() - t) * 1000)
            total = len(first) + len(r.read())
        res["stream_ok"] = total > 24000 * 2      # more than a second of 24 kHz PCM16
        res["ok"] = res["stt_ok"] and res["turn_ok"] and res["stream_ok"]
    except Exception as e:  # noqa: BLE001
        res["error"] = f"{type(e).__name__}: {e}"[:300]
    print(json.dumps(res))
    return 0 if res["ok"] else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1].rstrip("/") if len(sys.argv) > 1 else "http://127.0.0.1:8110"))
