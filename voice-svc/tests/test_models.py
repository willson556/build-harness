"""speech/models.py: pinned downloads, the verified-file memory, operator paths, no-download mode (file:// URLs, no network)."""
from __future__ import annotations

import hashlib
import threading

import pytest

from speech import models as M
from speech.settings import Settings


def _src(tmp_path, data: bytes):
    p = tmp_path / "src.bin"
    p.write_bytes(data)
    return p.as_uri(), hashlib.sha256(data).hexdigest()


def test_download_checks_and_remembers(tmp_path, monkeypatch):
    models = tmp_path / "models"
    url, sha = _src(tmp_path, b"model bytes")
    p = M.ensure_file(models, "a/m.onnx", url, sha, 11, True)
    assert p.read_bytes() == b"model bytes" and not list(models.rglob("*.part"))
    calls = []
    monkeypatch.setattr(M, "sha256_file", lambda f: calls.append(f) or sha)
    M.ensure_file(models, "a/m.onnx", url, sha, 11, True)
    assert calls == [], "a verified file (same size and mtime) is not hashed again"
    p.write_bytes(b"model bytez")             # changed on disk: hashed again
    monkeypatch.undo()
    M.ensure_file(models, "a/m.onnx", url, sha, 11, True)
    assert p.read_bytes() == b"model bytes", "a file that no longer matches is downloaded again"


def test_bad_download_leaves_nothing(tmp_path):
    url, _ = _src(tmp_path, b"tampered")
    with pytest.raises(M.ModelError, match="SHA-256"):
        M.ensure_file(tmp_path / "models", "m.onnx", url, "0" * 64, 8, True)
    assert not (tmp_path / "models" / "m.onnx").exists() and not list((tmp_path / "models").glob("*.part"))


def test_no_download_mode(tmp_path):
    url, sha = _src(tmp_path, b"x")
    with pytest.raises(M.ModelError, match="missing"):
        M.ensure_file(tmp_path / "models", "m.onnx", url, sha, 1, False)


def test_parallel_downloads_of_one_file(tmp_path):
    url, sha = _src(tmp_path, b"y" * 300_000)
    errs = []

    def one():
        try:
            M.ensure_file(tmp_path / "models", "m.onnx", url, sha, 300_000, True)
        except Exception as e:  # noqa: BLE001
            errs.append(e)
    ts = [threading.Thread(target=one) for _ in range(4)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert not errs and M.sha256_file(tmp_path / "models" / "m.onnx") == sha


def test_operator_paths_skip_their_pins(tmp_path, monkeypatch):
    monkeypatch.setenv("VOICE_SVC_HOME", str(tmp_path))
    monkeypatch.setenv("KOKORO_MODEL", str(tmp_path / "mine.onnx"))
    monkeypatch.setenv("SPEECH_DOWNLOAD", "0")
    s = Settings(preload=["none"])
    assert s.custom == {"kokoro_model"}
    with pytest.raises(M.ModelError, match="voices-v1.0.bin"):   # the voices file is still the pinned default
        M.ensure("kokoro", s)
    monkeypatch.setenv("KOKORO_VOICES", str(tmp_path / "v.bin"))
    M.ensure("kokoro", Settings(preload=["none"]))               # both the operator's: nothing checked


def test_shipped_pocket_voice(tmp_path, monkeypatch):
    """jarvis ships in speech/voices/ (VOICES.md): listed, pinned, checked in place, never downloaded, not the default."""
    from speech.settings import POCKET_VOICES
    assert "jarvis" in POCKET_VOICES and POCKET_VOICES[0] == "alba" and Settings().default_voice("pocket") != "jarvis"
    assert set(M.LOCAL_POCKET_VOICES) <= set(M.POCKET_VOICE_SHA)
    real = M.pocket_voice_path("jarvis")
    assert real.is_file() and M.sha256_file(real) == M.POCKET_VOICE_SHA["jarvis"], "the shipped file matches its pin"
    assert M.pocket_voice_path("alba") is None
    monkeypatch.setattr(M, "_hf_file", lambda *a, **k: pytest.fail("a shipped voice is never fetched"))
    monkeypatch.setattr(M, "_local_ok", set())
    assert M.ensure_pocket_voice("jarvis", download=False) == real
    # a changed or missing file is refused
    bad = tmp_path / "voices"; bad.mkdir()
    (bad / "jarvis.safetensors").write_bytes(b"not the voice")
    monkeypatch.setattr(M, "LOCAL_VOICE_DIR", bad); monkeypatch.setattr(M, "_local_ok", set())
    with pytest.raises(M.ModelError, match="SHA-256"):
        M.ensure_pocket_voice("jarvis")
    (bad / "jarvis.safetensors").unlink()
    with pytest.raises(M.ModelError, match="missing"):
        M.ensure_pocket_voice("jarvis")
