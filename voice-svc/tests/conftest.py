import pytest


@pytest.fixture(autouse=True)
def voices_dir(tmp_path, monkeypatch):
    """Every speech test gets an empty Chatterbox voices folder (when the local add-on is there): none reads or writes
    the real presets."""
    d = tmp_path / "voices"
    monkeypatch.setenv("CHATTERBOX_VOICES_DIR", str(d))
    return d
