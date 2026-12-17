"""Voice round trip against a running speech service (the release gate's voice step, scripts/pkg-check.sh):

    python3 roundtrip.py http://127.0.0.1:8110        # stdlib only: runs in the image, or anywhere with python3

1. POST /tts (Pocket, WAV) makes a sentence; 2. POST /stt must read the same words back; 3. POST /turn must score the
end of the sentence (with a short pause after it) as finished; 4. POST /tts/stream must stream PCM; 5. meeting mode: two stock voices one after the other in one clip, POST /utt must
answer the words and a 192-d fingerprint, and POST /cluster must put the two voices' own fingerprints in two groups. (Splitting
a clip by voice is not asked of synthetic voices: pyannote hears two Pocket voices as one speaker; build's
e2e-meeting-speakers.mjs checks it on real readers.) Prints one JSON line with the timings; exit 0 only if every step passed.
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
SECOND = ("Thanks, I will look at the logs after lunch and send you a short summary of what went wrong with the job.",
          "michael")    # a second stock voice for the meeting step (the first is the service's default)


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


def meeting(base: str, first_wav: bytes, res: dict) -> None:
    """Two voices in one clip through /utt; their fingerprints through /cluster."""
    import array
    other, _ = post(base, "/tts", json.dumps({"text": SECOND[0], "voice": SECOND[1], "format": "wav"}).encode(),
                    "application/json")
    a, _ = wav16k(first_wav, 0.4)
    b, _ = wav16k(other, 0.3)
    pcm = lambda w: array.array("h", w[44:])   # noqa: E731  (our own 16 kHz mono 16-bit WAVs: 44-byte header)
    both = pcm(a) + pcm(b)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16000)
        w.writeframes(both.tobytes())
    t = time.monotonic()
    u = json.loads(post(base, "/utt", buf.getvalue(), "audio/wav")[0])
    res["utt_ms"] = int((time.monotonic() - t) * 1000)
    res["utt_words"] = len(words(u.get("text", "")))
    ea = json.loads(post(base, "/utt", a, "audio/wav")[0]).get("emb") or []
    eb = json.loads(post(base, "/utt", b, "audio/wav")[0]).get("emb") or []
    # n=2 as the panel's People box asks (the bisected threshold); the plain threshold is build's to choose
    labels = json.loads(post(base, "/cluster", json.dumps({"embs": [ea, eb, ea], "n": 2}).encode(), "application/json")[0])["labels"]
    res["cluster"] = labels
    res["meeting_ok"] = (len(u.get("emb") or []) == 192 and res["utt_words"] >= 25 and len(labels) == 3
                         and labels[0] == labels[2] != labels[1])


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
        meeting(base, audio, res)
        res["ok"] = res["ok"] and res.get("meeting_ok", False)
    except Exception as e:  # noqa: BLE001
        res["error"] = f"{type(e).__name__}: {e}"[:300]
    print(json.dumps(res))
    return 0 if res["ok"] else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1].rstrip("/") if len(sys.argv) > 1 else "http://127.0.0.1:8110"))
