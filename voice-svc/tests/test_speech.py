"""Speech service unit tests with fake engines (no models): every endpoint, voice-svc's edge cases, the phone TTS
socket, the streaming STT socket, priorities and cancellation."""
from __future__ import annotations

import asyncio
import io
import json
import threading
import time

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from speech import server as srv
from speech.engines import TTSEngine
from speech.sched import PRIORITIES, Pool, parse_priority
from speech.settings import POCKET_VOICES, Settings
from speech.stream import LocalParams
from speech.tts import TTSJob, TTSRequest


# ------------------------------------------------------------------------------------------------------ fakes
class FakeTTS(TTSEngine):
    """50 ms of 440 Hz per word, in one chunk per word (like a streaming engine); records stops."""

    def __init__(self, name="pocket", voices=None, native_speed=None, delay=0.0, sr=24000):
        self.name = name
        super().__init__({"pocket": "alba", "kokoro": "af_heart"}[name])
        self._voices = voices or ({"pocket": POCKET_VOICES, "kokoro": ["af_heart", "am_michael"]}[name])
        self.native_speed = (name != "pocket") if native_speed is None else native_speed
        self.delay = delay
        self.sample_rate = sr
        self.calls: list[tuple] = []
        self.stopped = threading.Event()
        self.active = 0
        self.max_active = 0
        self._lock = threading.Lock()

    def voices(self):
        return self._voices

    def stream(self, text, voice, speed, stop):
        self.calls.append((text, voice, speed))
        with self._lock:
            self.active += 1
            self.max_active = max(self.max_active, self.active)
        try:
            for _ in text.split():
                if stop.is_set():
                    self.stopped.set()
                    return
                time.sleep(self.delay)
                n = int(self.sample_rate * 0.05)
                t = np.arange(n) / self.sample_rate
                yield (0.3 * np.sin(2 * np.pi * 440 * t)).astype(np.float32), 0
            if stop.is_set():
                self.stopped.set()
        finally:
            if stop.is_set():
                self.stopped.set()
            with self._lock:
                self.active -= 1


class FakeSTT:
    name = "parakeet"
    model_name = "parakeet-tdt-0.6b-v2-int8"

    def __init__(self, text="hello there"):
        self.text = text
        self.calls = 0

    def transcribe(self, audio):
        self.calls += 1
        if len(audio) < 1600 or float(np.sqrt((audio ** 2).mean())) < 1e-4:
            return ""
        return self.text

    transcribe_short = transcribe


class FakeTurn:
    model_name = "smart-turn-v3.2-cpu.onnx"

    def __init__(self, p=0.95):
        self.p = p

    def prob(self, audio):
        return None if len(audio) < 1600 else 0.42

    def prob_stream(self, a16):
        return self.p


class EnergyVAD:
    """Stands in for Silero: 'speech' = loud window."""

    def __call__(self, w, sr):
        return np.array([0.99 if float(np.sqrt(np.mean(w * w))) > 0.05 else 0.01])


def fakes(**over):
    e = {"pocket": FakeTTS("pocket"), "kokoro": FakeTTS("kokoro"),
         "parakeet": FakeSTT(), "turn": FakeTurn(), "silero": EnergyVAD}
    e.update(over)
    return e


def settings(**kw):
    kw.setdefault("preload", ["none"])
    return Settings(**kw)


@pytest.fixture
def eng():
    return fakes()


@pytest.fixture
def client(eng):
    with TestClient(srv.create_app(settings(), eng)) as c:
        yield c


def wav16(seconds=1.0, amp=0.3, sr=16000) -> bytes:
    t = np.arange(int(sr * seconds)) / sr
    buf = io.BytesIO()
    sf.write(buf, (amp * np.sin(2 * np.pi * 300 * t)).astype(np.float32), sr, format="WAV", subtype="PCM_16")
    return buf.getvalue()


# ------------------------------------------------------------------------------------------------------ /health
def test_health_matches_voice_svc_shape(client):
    j = client.get("/health").json()
    assert list(j) == ["ok", "tts_engine", "stt_engine", "stt_model", "voice", "voices", "turn_model", "version"]
    assert j == {"ok": True, "tts_engine": "pocket", "stt_engine": "parakeet", "stt_model": "parakeet-tdt-0.6b-v2-int8",
                 "voice": "alba", "voices": POCKET_VOICES, "turn_model": "smart-turn-v3.2-cpu.onnx", "version": "dev"}


def test_health_turn_model_null_when_missing():
    e = fakes()
    del e["turn"]
    s = settings()
    s.turn_model = s.turn_model.with_name("does-not-exist.onnx")
    with TestClient(srv.create_app(s, e)) as c:
        assert c.get("/health").json()["turn_model"] is None
        assert c.post("/turn", content=wav16()).status_code == 503


# ------------------------------------------------------------------------------------------------------ /stt
def test_stt_ok(client):
    r = client.post("/stt", content=wav16(1.5))
    assert r.status_code == 200
    j = r.json()
    assert list(j) == ["text", "audio_s", "ms"] and j["text"] == "hello there" and j["audio_s"] == 1.5


def test_stt_silence_is_empty(client):
    assert client.post("/stt", content=wav16(1.0, amp=0.0)).json()["text"] == ""


def test_stt_errors(client, monkeypatch):
    r = client.post("/stt", content=b"")
    assert r.status_code == 400 and r.json() == {"detail": "empty body"}
    r = client.post("/stt", content=b"not audio at all")
    assert r.status_code == 400 and r.json()["detail"].startswith("could not decode audio")
    monkeypatch.setattr(srv, "MAX_AUDIO_BYTES", 100)
    r = client.post("/stt", content=wav16())
    assert r.status_code == 413 and r.json() == {"detail": "audio too large"}


def test_stt_non_wav_goes_through_ffmpeg(client):
    buf = io.BytesIO()
    t = np.arange(48000) / 48000
    sf.write(buf, (0.3 * np.sin(2 * np.pi * 300 * t)).astype(np.float32), 48000, format="FLAC")
    j = client.post("/stt", content=buf.getvalue()).json()
    assert j["audio_s"] == 1.0 and j["text"] == "hello there"


def test_stt_bad_priority(client):
    assert client.post("/stt?priority=urgent", content=wav16()).status_code == 400


# ------------------------------------------------------------------------------------------------------ /turn
def test_turn(client):
    r = client.post("/turn", content=wav16())
    assert r.status_code == 200 and list(r.json()) == ["turn", "ms"] and r.json()["turn"] == 0.42
    r = client.post("/turn", content=wav16(0.05))
    assert r.status_code == 400 and r.json() == {"detail": "clip too short"}
    assert client.post("/turn", content=b"").status_code == 400


# ------------------------------------------------------------------------------------------------------ POST /tts
def test_tts_mp3_and_wav(client):
    r = client.post("/tts", json={"text": "one two three four"})
    assert r.status_code == 200 and r.headers["content-type"] == "audio/mpeg"
    assert r.headers["x-audio-seconds"] == "0.20" and int(r.headers["x-synth-ms"]) >= 0
    assert r.content[:3] == b"ID3" or r.content[0] == 0xFF
    r = client.post("/tts", json={"text": "one two", "format": "wav"})
    assert r.headers["content-type"] == "audio/wav" and r.content[:4] == b"RIFF"
    a, sr = sf.read(io.BytesIO(r.content))
    assert sr == 24000 and len(a) == 2400


def test_tts_pocket_speed_is_a_tempo_change(client, eng):
    r = client.post("/tts", json={"text": "one two three four", "format": "wav", "speed": 2.0})
    a, sr = sf.read(io.BytesIO(r.content))
    assert r.headers["x-audio-seconds"] == "0.20"          # voice-svc: before the tempo change
    assert abs(len(a) / sr - 0.10) < 0.02
    assert eng["pocket"].calls[-1][2] == 1.0                # Pocket itself got speed 1
    client.post("/tts", json={"text": "x", "speed": 9})
    assert eng["pocket"].calls[-1][2] == 1.0


def test_tts_kokoro_speed_is_native_and_clamped(client, eng):
    client.post("/tts", json={"text": "a b", "engine": "kokoro", "speed": 9})
    assert eng["kokoro"].calls[-1][2] == 2.0


def test_tts_errors(client):
    assert client.post("/tts", json={"text": "  "}).json() == {"detail": "empty text"}
    r = client.post("/tts", json={"text": "x" * 2001})
    assert r.status_code == 413 and r.json()["detail"].startswith("text too long")
    r = client.post("/tts", json={"text": "hi", "format": "ogg"})
    assert r.status_code == 400 and r.json() == {"detail": "format must be mp3 or wav"}
    assert client.post("/tts", json={"voice": "alba"}).status_code == 422
    assert client.post("/tts", content=b"nope", headers={"content-type": "application/json"}).status_code == 422
    assert client.post("/tts", json={"text": "hi", "engine": "espeak"}).status_code == 400
    assert client.post("/tts", json={"text": "hi", "rate": 44100}).status_code == 400
    assert client.post("/tts", json={"text": "hi", "priority": "now"}).status_code == 400


def test_tts_voice_rules(client, eng):
    r = client.post("/tts", json={"text": "hi", "voice": "af_heart"})       # stale Kokoro name under Pocket
    assert r.status_code == 200 and eng["pocket"].calls[-1][1] == "alba"
    client.post("/tts", json={"text": "hi", "voice": "eve"})
    assert eng["pocket"].calls[-1][1] == "eve"
    r = client.post("/tts", json={"text": "hi", "voice": "alba", "engine": "kokoro"})
    assert r.status_code == 400 and r.json() == {"detail": "unknown voice alba"}


def test_tts_mulaw_8k_for_the_phrase_cache(client):
    r = client.post("/tts", json={"text": "one two three four", "format": "mulaw", "rate": 8000, "engine": "kokoro"})
    assert r.status_code == 200 and r.headers["content-type"] == "audio/basic"
    assert r.headers["x-sample-rate"] == "8000"
    assert len(r.content) % 160 == 0 and abs(len(r.content) - 1600) <= 160


def test_tts_pcm16_rate(client):
    r = client.post("/tts", json={"text": "one two", "format": "pcm16", "rate": 16000})
    assert r.headers["x-sample-rate"] == "16000" and r.headers["content-type"] == "application/octet-stream"
    assert abs(len(r.content) // 2 - 1600) <= 4


def test_tts_mp3_at_other_rate(client):
    r = client.post("/tts", json={"text": "one two three", "rate": 16000, "format": "wav"})
    a, sr = sf.read(io.BytesIO(r.content))
    assert sr == 16000


def test_tts_engine_alias_and_dropped_engines(client):
    r = client.post("/tts", json={"text": "a b c", "engine": "kokoro-onnx", "format": "wav"})
    assert r.status_code == 200
    r = client.post("/tts", json={"text": "a b c", "engine": "piper", "format": "wav"})   # dropped 2026-12-16
    assert r.status_code == 400


def test_engine_load_failure_is_503():
    e = fakes()
    del e["kokoro"]
    s = settings()
    s.kokoro_model = s.kokoro_model.with_name("missing.onnx")
    with TestClient(srv.create_app(s, e)) as c:
        r = c.post("/tts", json={"text": "hi", "engine": "kokoro"})
        assert r.status_code == 503 and "kokoro not available" in r.json()["detail"]
        assert "kokoro" in c.get("/status").json()["failed"]


# ------------------------------------------------------------------------------------------------------ /tts/stream
def test_tts_stream_pcm(client):
    with client.stream("POST", "/tts/stream", json={"text": "one two three"}) as r:
        assert r.status_code == 200 and r.headers["x-sample-rate"] == "24000"
        assert r.headers["content-type"] == "application/octet-stream"
        body = b"".join(r.iter_bytes())
    assert len(body) == 3 * 1200 * 2


def test_tts_stream_ignores_unknown_format_like_voice_svc(client):
    with client.stream("POST", "/tts/stream", json={"text": "one", "format": "mp3"}) as r:
        assert r.headers["content-type"] == "application/octet-stream"


def test_tts_stream_mulaw_8k(client):
    with client.stream("POST", "/tts/stream", json={"text": "one two", "format": "mulaw", "rate": 8000}) as r:
        assert r.headers["x-sample-rate"] == "8000" and r.headers["content-type"] == "audio/basic"
        body = b"".join(r.iter_bytes())
    assert abs(len(body) - 800) <= 8


def test_tts_stream_with_tempo(client):
    with client.stream("POST", "/tts/stream", json={"text": "one two three four", "speed": 2.0}) as r:
        body = b"".join(r.iter_bytes())
    assert abs(len(body) / 2 / 24000 - 0.10) < 0.03


def test_tts_stream_errors(client):
    assert client.post("/tts/stream", json={"text": ""}).status_code == 400
    assert client.post("/tts/stream", json={"text": "x" * 2001}).status_code == 413
    assert client.post("/tts/stream", json={"text": "hi", "voice": "zz", "engine": "kokoro"}).status_code == 400


# ------------------------------------------------------------------------------------------------------ WS /tts
def _ws_collect(ws, rid):
    audio = b""
    while True:
        m = ws.receive()
        if m.get("bytes") is not None:
            audio += m["bytes"]
            assert len(m["bytes"]) % 160 == 0
            continue
        d = json.loads(m["text"])
        if d.get("id") == rid and d.get("done"):
            return audio, d


def test_ws_tts_contract(client, eng):
    with client.websocket_connect("/tts") as ws:
        ws.send_text(json.dumps({"text": "one two three four", "id": "a"}))
        ws.send_text(json.dumps({"text": "five six", "id": "b", "voice": "am_michael"}))
        a, da = _ws_collect(ws, "a")
        b, db = _ws_collect(ws, "b")
    assert abs(len(a) - 1600) <= 160 and abs(len(b) - 800) <= 160
    assert set(da["ms"]) >= {"first_audio", "total"} and "cancelled" not in da
    assert eng["kokoro"].calls[-1][1] == "am_michael"       # call engine default = kokoro


def test_ws_tts_unknown_voice_falls_back_and_engine_choice(client, eng):
    with client.websocket_connect("/tts") as ws:
        ws.send_text(json.dumps({"text": "hi there", "id": "a", "voice": "nobody"}))
        _ws_collect(ws, "a")
        ws.send_text(json.dumps({"text": "hi there", "id": "b", "engine": "pocket", "voice": "eve"}))
        _ws_collect(ws, "b")
        ws.send_text(json.dumps({"text": "hi", "id": "c", "engine": "nope"}))
        _, dc = _ws_collect(ws, "c")
    assert eng["kokoro"].calls[-1][1] == "af_heart" and eng["pocket"].calls[-1][1] == "eve"
    assert "error" in dc


def test_ws_tts_cancel_stops_the_engine():
    e = fakes(kokoro=FakeTTS("kokoro", delay=0.05))
    with TestClient(srv.create_app(settings(), e)) as c, c.websocket_connect("/tts") as ws:
        ws.send_text(json.dumps({"text": " ".join(["word"] * 60), "id": "long"}))
        m = ws.receive()
        assert m.get("bytes")
        ws.send_text(json.dumps({"cancel": "long"}))
        ws.send_text(json.dumps({"text": "after", "id": "next"}))
        _, d = _ws_collect(ws, "long")
        assert d.get("cancelled") is True
        _, d2 = _ws_collect(ws, "next")
        assert "ms" in d2
    assert e["kokoro"].stopped.wait(1.0)


def test_ws_tts_cancel_before_start(client):
    with client.websocket_connect("/tts") as ws:
        ws.send_text(json.dumps({"cancel": "x"}))
        ws.send_text(json.dumps({"text": "hello", "id": "x"}))
        _, d = _ws_collect(ws, "x")
    assert d == {"id": "x", "done": True, "cancelled": True}


def test_ws_tts_pcm16_format(client):
    with client.websocket_connect("/tts") as ws:
        ws.send_text(json.dumps({"text": "one two", "id": "p", "format": "pcm16", "rate": 16000}))
        audio = b""
        while True:
            m = ws.receive()
            if m.get("bytes") is not None:
                audio += m["bytes"]
            elif json.loads(m["text"]).get("done"):
                break
    assert abs(len(audio) // 2 - 1600) <= 8


# ------------------------------------------------------------------------------------------------------ WS /stt/stream
def _speech_pcm16(rate, plan):
    """plan: [(seconds, loud?)] -> PCM16 bytes."""
    out = []
    for secs, loud in plan:
        t = np.arange(int(rate * secs)) / rate
        x = (0.3 * np.sin(2 * np.pi * 220 * t)) if loud else np.zeros(len(t))
        out.append((x * 32767).astype("<i2").tobytes())
    return b"".join(out)


def _events(ws, until, limit=50):
    evs = []
    for _ in range(limit):
        d = json.loads(ws.receive_text())
        evs.append(d)
        if d["type"] == until:
            break
    return evs


@pytest.mark.parametrize("rate", [8000, 16000])
def test_stt_stream_ends_turn(client, rate):
    with client.websocket_connect(f"/stt/stream?rate={rate}&encoding=pcm16") as ws:
        ready = json.loads(ws.receive_text())
        assert ready["type"] == "ready" and ready["rate"] == rate and ready["params"]["check_ms"] == 200
        ws.send_bytes(_speech_pcm16(rate, [(0.2, False), (0.8, True), (0.6, False)]))
        evs = _events(ws, "end")
    kinds = [e["type"] for e in evs]
    assert kinds[0] == "speech_started" and kinds[-1] == "end"
    assert evs[-1]["text"] == "hello there" and evs[-1]["reason"] == "turn"


def test_stt_stream_eager_then_resumed_then_end():
    e = fakes(turn=FakeTurn(0.7))
    with TestClient(srv.create_app(settings(), e)) as c, c.websocket_connect("/stt/stream?rate=8000") as ws:
        json.loads(ws.receive_text())
        ws.send_text(json.dumps({"params": {"interim_s": 0}}))
        assert json.loads(ws.receive_text())["params"]["interim_s"] == 0
        ws.send_bytes(_speech_pcm16(8000, [(0.6, True), (0.4, False)]))
        evs = _events(ws, "eager_end")
        assert evs[-1]["text"] == "hello there"
        ws.send_bytes(_speech_pcm16(8000, [(0.5, True)]))
        assert _events(ws, "resumed")[-1]["type"] == "resumed"
        ws.send_bytes(_speech_pcm16(8000, [(1.0, False)]))
        end = _events(ws, "end")[-1]
    assert end["reason"] == "silence" and end["text"] == "hello there"


def test_stt_stream_mulaw_and_flush(client):
    from speech.phone import to_mulaw
    t = np.arange(8000) / 8000
    ul = to_mulaw((0.3 * np.sin(2 * np.pi * 220 * t)).astype(np.float32))
    with client.websocket_connect("/stt/stream?rate=8000&encoding=mulaw") as ws:
        json.loads(ws.receive_text())
        ws.send_bytes(ul)
        assert _events(ws, "speech_started")[-1]["type"] == "speech_started"
        ws.send_text(json.dumps({"type": "flush"}))
        end = _events(ws, "end")[-1]
        assert end["reason"] == "flush"
        ws.send_text(json.dumps({"type": "stats"}))
        st = _events(ws, "stats")[-1]
        assert "checks" in st


def test_stt_stream_noise_only_withdraws():
    e = fakes(parakeet=FakeSTT(text=""), turn=FakeTurn(0.2))
    with TestClient(srv.create_app(settings(), e)) as c, c.websocket_connect("/stt/stream?rate=8000") as ws:
        json.loads(ws.receive_text())
        ws.send_bytes(_speech_pcm16(8000, [(0.5, True), (1.0, False)]))
        evs = _events(ws, "resumed")
    assert evs[-1] == {"type": "resumed", "reason": "noise"}


def test_stt_stream_bad_params(client):
    with client.websocket_connect("/stt/stream?rate=44100") as ws:
        assert json.loads(ws.receive_text())["type"] == "error"
    with client.websocket_connect("/stt/stream?encoding=opus") as ws:
        assert json.loads(ws.receive_text())["type"] == "error"


def test_local_params_round_trip():
    p = LocalParams.from_dict({"check_ms": 150, "turn_high": "0.8", "nope": 1})
    assert p.check_ms == 150 and p.turn_high == 0.8
    assert LocalParams.from_dict(p.to_dict()) == p


# ------------------------------------------------------------------------------------------------------ status/warm
def test_status_and_warm(client):
    j = client.get("/status").json()
    assert set(j["pools"]) == {*srv.ENGINES_TTS, "stt"} and j["pools"]["pocket"]["slots"] == 2
    w = client.post("/warm", json={"engines": ["kokoro", "bogus"]}).json()["engines"]
    assert w["kokoro"]["ok"] is True and w["bogus"]["ok"] is False


# ------------------------------------------------------------------------------------------------------ scheduler
def test_parse_priority():
    assert parse_priority(None) == PRIORITIES["voice"] and parse_priority("call") == 0 and parse_priority("2") == 2
    with pytest.raises(ValueError):
        parse_priority("urgent")


@pytest.mark.asyncio
async def test_pool_serves_by_priority_then_fifo():
    pool = Pool("t", 1)
    first = await pool.acquire(1)
    order = []

    async def want(p, tag):
        s = await pool.acquire(p)
        order.append(tag)
        await asyncio.sleep(0.01)
        s.release()
    tasks = [asyncio.create_task(want(2, "batch")), asyncio.create_task(want(1, "voice1")),
             asyncio.create_task(want(0, "call")), asyncio.create_task(want(1, "voice2"))]
    await asyncio.sleep(0.01)
    first.release()
    await asyncio.gather(*tasks)
    assert order == ["call", "voice1", "voice2", "batch"]


@pytest.mark.asyncio
async def test_pool_batch_never_takes_the_last_slot():
    pool = Pool("t", 2)
    b1 = await pool.acquire(2)
    t = asyncio.create_task(pool.acquire(2))
    await asyncio.sleep(0.01)
    assert not t.done()                                  # one slot left: batch waits
    c = await asyncio.wait_for(pool.acquire(0), 0.1)     # a call gets it at once
    c.release()
    b1.release()
    s = await asyncio.wait_for(t, 0.1)
    s.release()
    assert pool.busy == 0


@pytest.mark.asyncio
async def test_pool_release_from_thread_and_cancelled_waiter():
    pool = Pool("t", 1)
    s = await pool.acquire(1)
    waiter = asyncio.create_task(pool.acquire(1))
    await asyncio.sleep(0.01)
    waiter.cancel()
    with pytest.raises(asyncio.CancelledError):
        await waiter
    await asyncio.to_thread(s.release)                   # e.g. a producer thread's end
    await asyncio.sleep(0.01)
    assert pool.busy == 0
    s2 = await asyncio.wait_for(pool.acquire(0), 0.1)
    s2.release()


@pytest.mark.asyncio
async def test_two_slots_run_two_jobs_at_once_one_slot_serializes():
    for slots, expect in ((2, 2), (1, 1)):
        e = FakeTTS("kokoro", delay=0.02)
        pool = Pool("kokoro", slots)

        async def run():
            job = TTSJob(e, pool, TTSRequest("a b c d e", "af_heart", 1.0, 0, 8000, "mulaw", True, True))
            return b"".join([c async for c in job.chunks()])
        outs = await asyncio.gather(run(), run())
        assert all(len(o) % 160 == 0 and o for o in outs)
        assert e.max_active == expect


@pytest.mark.asyncio
async def test_cut_stream_stops_engine_and_frees_slot_only_after():
    e = FakeTTS("pocket", delay=0.03)
    pool = Pool("pocket", 1)
    job = TTSJob(e, pool, TTSRequest(" ".join(["w"] * 100), "alba", 1.0, 1, None, "pcm16"))
    gen = job.chunks()
    first = await gen.__anext__()
    assert first and pool.busy == 1
    job.cancel()
    await gen.aclose()
    assert await asyncio.to_thread(e.stopped.wait, 1.0)
    for _ in range(50):
        if pool.busy == 0:
            break
        await asyncio.sleep(0.01)
    assert pool.busy == 0 and len(e.calls) == 1


@pytest.mark.asyncio
async def test_live_call_jumps_the_tts_queue():
    """Two voice-mode jobs hold both slots and two more wait; a call request is served before the waiting ones."""
    e = FakeTTS("pocket", delay=0.02)
    pool = Pool("pocket", 2)
    done = []

    async def job(tag, prio):
        j = TTSJob(e, pool, TTSRequest("a b c d", "alba", 1.0, prio, None, "pcm16"))
        async for _ in j.chunks():
            pass
        done.append(tag)
    t = [asyncio.create_task(job(f"v{i}", 1)) for i in range(4)]
    await asyncio.sleep(0.01)
    t.append(asyncio.create_task(job("call", 0)))
    await asyncio.gather(*t)
    assert done.index("call") < done.index("v3") and done.index("call") <= 3
