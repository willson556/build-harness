"""Run the speech service in-process on a free port (a uvicorn thread), for tests that need a real socket."""
from __future__ import annotations

import socket
import threading
import time
from contextlib import contextmanager

import uvicorn

from speech.server import create_app
from speech.settings import Settings


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@contextmanager
def running(settings: Settings | None = None, engines: dict | None = None, preload: list[str] | None = None):
    port = free_port()
    s = settings or Settings(port=port, preload=preload or ["turn"])
    s.port = port
    server = uvicorn.Server(uvicorn.Config(create_app(s, engines), host="127.0.0.1", port=port, log_level="warning"))
    t = threading.Thread(target=server.run, daemon=True)
    t.start()
    deadline = time.time() + 120
    while not server.started:
        if time.time() > deadline or not t.is_alive():
            raise RuntimeError("speech service did not start")
        time.sleep(0.05)
    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        server.should_exit = True
        t.join(timeout=10)
