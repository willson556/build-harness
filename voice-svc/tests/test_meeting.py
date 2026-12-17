"""speech/meeting.py: Parakeet words with times, /utt and /cluster routes, clustering, the idle drop (no models)."""
from __future__ import annotations

from types import SimpleNamespace

import numpy as np
import pytest
from fastapi.testclient import TestClient

from speech import meeting as MT
from speech import server as srv
from tests.test_speech import fakes, settings


class FakeAsr:
    """engines.Parakeet with a fake recognizer: tokens with start times and durations; `empty_first` answers nothing on the
    first decode of each clip (Parakeet's occasional empty result)."""

    def __init__(self, tokens, ts, du, text, empty_first=False):
        from speech.engines import Parakeet
        self.r = SimpleNamespace(tokens=tokens, timestamps=ts, durations=du, text=text)
        self.calls = []
        outer = self

        class Rec:
            def create_stream(self):
                st = SimpleNamespace(result=None)
                st.accept_waveform = lambda sr, a: setattr(st, "n", len(a))
                return st

            def decode_stream(self, st):
                outer.calls.append(st.n)
                empty = SimpleNamespace(tokens=[], timestamps=[], durations=[], text="")
                st.result = empty if (empty_first and len(outer.calls) % 2 == 1) else outer.r
        self.p = Parakeet.__new__(Parakeet)
        self.p.asr = Rec()

    def decode(self, a):
        return self.p.decode(a)


def test_parakeet_words_join_tokens_into_timed_words():
    asr = FakeAsr([" N", "um", "ber", " t", "en", "."], [0.32, 0.40, 0.48, 0.72, 0.88, 1.0], [0.08, 0.08, 0.16, 0.16, 0.08, 0.04],
                  "Number ten.")
    text, words = MT.parakeet_words(asr, 0.1 * np.ones(32000, np.float32))
    assert text == "Number ten."
    assert [w.word for w in words] == [" Number", " ten."]
    assert words[0].start == pytest.approx(0.32) and words[0].end == pytest.approx(0.64)
    assert words[1].start == pytest.approx(0.72) and words[1].end == pytest.approx(1.04)
    assert "".join(w.word for w in words).strip() == "Number ten."


def test_parakeet_words_without_durations():
    asr = FakeAsr([" hi", " there"], [0.1, 0.5], [], "hi there")
    _, words = MT.parakeet_words(asr, 0.1 * np.ones(16000, np.float32))
    assert words[0].end == pytest.approx(0.18) and words[1].start == pytest.approx(0.5)


def test_empty_result_on_speech_is_retried_with_a_silent_tail():
    asr = FakeAsr([" hi", " there"], [0.1, 0.5], [0.2, 0.3], "hi there", empty_first=True)
    text, words = MT.parakeet_words(asr, 0.1 * np.ones(16000, np.float32))
    assert text == "hi there" and len(words) == 2
    assert asr.calls == [16000, 16000 + 4800], "decoded again with 0.3 s of silence after it"
    assert asr.p.transcribe_short(0.1 * np.ones(16000, np.float32)) == "hi there", "/stt's path gets the retry too"


def test_silence_gives_no_words():
    asr = FakeAsr([], [], [], "")
    assert MT.parakeet_words(asr, np.zeros(16000, np.float32)) == ("", [])


def test_cluster_threshold_and_headcount():
    pytest.importorskip("sherpa_onnx")
    rng = np.random.default_rng(0)
    centers = rng.normal(size=(3, 192))
    X = np.concatenate([c + 0.05 * rng.normal(size=(4, 192)) for c in centers])
    X /= np.linalg.norm(X, axis=1, keepdims=True)
    assert len(set(MT.cluster(X.tolist(), 0.5, 0))) == 3
    assert len(set(MT.cluster(X.tolist(), 0.5, 2))) == 2
    assert MT.cluster([], 0.5, 0) == [] and MT.cluster([X[0].tolist()], 0.5, 0) == [0]


def test_utt_and_cluster_routes(monkeypatch):
    monkeypatch.setattr(MT, "utterance", lambda asr, mm, x: {"text": "hello", "emb": [0.0] * 192, "dur": round(len(x) / 16000, 2), "ms": 1})
    monkeypatch.setattr(MT, "cluster", lambda embs, t, n: list(range(len(embs))))
    with TestClient(srv.create_app(settings(), fakes())) as c:
        import io

        import soundfile as sf
        buf = io.BytesIO()
        sf.write(buf, 0.1 * np.ones(16000, np.float32), 16000, format="WAV", subtype="PCM_16")
        r = c.post("/utt?prompt=Kubernetes,Grafana", content=buf.getvalue())
        assert r.status_code == 200 and r.json()["text"] == "hello" and r.json()["dur"] == 1.0
        assert c.post("/utt", content=b"").status_code == 400
        assert c.post("/cluster", json={"embs": [[1.0], [0.0]], "n": 2}).json() == {"labels": [0, 1]}
        assert c.post("/cluster", content=b"not json").status_code == 400
        assert c.get("/status").json()["meeting"] == {"on": True, "loaded": False}


def test_meeting_off():
    s = settings()
    s.meeting = False
    with TestClient(srv.create_app(s, fakes())) as c:
        assert c.post("/utt", content=b"x").status_code == 404
        assert c.post("/cluster", json={"embs": []}).status_code == 404


def test_failed_load_leaves_nothing_half_loaded(monkeypatch, tmp_path):
    import sys
    import types
    from speech import models
    monkeypatch.setattr(models, "ensure", lambda name, s: None)
    fake_sherpa = types.SimpleNamespace(SpeakerEmbeddingExtractor=lambda cfg: "emb", SpeakerEmbeddingExtractorConfig=lambda **k: k)

    class BadOrt:
        SessionOptions = lambda self=None: types.SimpleNamespace()   # noqa: E731

        @staticmethod
        def InferenceSession(*a, **k):
            raise RuntimeError("bad model")
    monkeypatch.setitem(sys.modules, "sherpa_onnx", fake_sherpa)
    monkeypatch.setitem(sys.modules, "onnxruntime", BadOrt)
    mm = MT.MeetingModels(settings(), idle_s=900)
    with pytest.raises(RuntimeError):
        mm.get()
    assert mm.emb is None and mm.seg is None and not mm.loaded


def test_idle_drop():
    mm = MT.MeetingModels(settings(), idle_s=900)
    mm.emb, mm.seg, mm.last = object(), object(), 1000.0
    assert not mm.drop_if_idle(now=1500.0) and mm.loaded
    assert mm.drop_if_idle(now=2000.0) and not mm.loaded
