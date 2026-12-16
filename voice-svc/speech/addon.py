"""The local Chatterbox add-on (voice-svc/addons/: never exported, never in the image), loaded only when present.

Without it the service has exactly the packaged engines (Parakeet, Smart Turn, Silero, Pocket, Kokoro) and no
`/voices/chatterbox` routes; nothing else changes.
"""
from __future__ import annotations

from .settings import CHATTERBOX_ADDON


def modules():
    """(chatterbox, chatterbox_voices, chatterbox_routes) modules, or Nones without the add-on."""
    if not CHATTERBOX_ADDON:
        return None, None, None
    from addons import chatterbox, chatterbox_routes, chatterbox_voices
    return chatterbox, chatterbox_voices, chatterbox_routes


def chatterbox_engine(s):
    if not CHATTERBOX_ADDON:
        raise ValueError("unknown engine chatterbox (the local add-on is not installed)")
    from addons.chatterbox import ChatterboxEngine, socket_path
    return ChatterboxEngine(s.chatterbox_socket or socket_path(), s.chatterbox_first_ms / 1000,
                            warm_voices=s.chatterbox_warm_voices)
