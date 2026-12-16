"""Worker pools with priority classes (replaces voice-svc's one `stt_lock` / `tts_lock`).

Each engine has a pool of `slots` (how many jobs may run on it at once, sized from RAM/CPU measurements). A job
asks for a slot with a priority; when all slots are busy, waiters are served by priority class first
(call < voice < batch, lower is sooner), then first come first served. Batch jobs never take the last free slot of a
pool with more than one slot, so a live call or a voice reply always finds one within one job's time.

The slot is a token released explicitly (`release()`), not by a context manager, because a streaming job holds it
until its producer thread has really stopped (a cut client must not free the engine while it still runs).
"""
from __future__ import annotations

import asyncio
import heapq
import itertools
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field

PRIORITIES = {"call": 0, "voice": 1, "batch": 2}


def parse_priority(p: str | int | None, default: str = "voice") -> int:
    if p is None or p == "":
        return PRIORITIES[default]
    if isinstance(p, int) or (isinstance(p, str) and p.isdigit()):
        v = int(p)
        if v in PRIORITIES.values():
            return v
    elif p in PRIORITIES:
        return PRIORITIES[p]
    raise ValueError(f"priority must be one of {', '.join(PRIORITIES)}")


@dataclass
class Slot:
    pool: "Pool"
    prio: int
    t_wait: float = 0.0           # seconds spent waiting for it
    _released: bool = field(default=False, repr=False)

    def release(self) -> None:
        if not self._released:
            self._released = True
            self.pool._release()


class Pool:
    def __init__(self, name: str, slots: int):
        self.name = name
        self.slots = max(1, int(slots))
        self.busy = 0
        self._waiters: list[tuple[int, int, asyncio.Future]] = []
        self._seq = itertools.count()
        self.served = [0, 0, 0]
        self.max_wait_ms = [0, 0, 0]
        self._loop: asyncio.AbstractEventLoop | None = None
        self.executor = ThreadPoolExecutor(max_workers=self.slots, thread_name_prefix=f"pool-{name}")

    def _may_take(self, prio: int) -> bool:
        free = self.slots - self.busy
        if free <= 0:
            return False
        if prio >= PRIORITIES["batch"] and self.slots > 1 and free <= 1:
            return False
        return True

    async def acquire(self, prio: int) -> Slot:
        self._loop = asyncio.get_running_loop()
        t0 = time.monotonic()
        if self._may_take(prio) and not any(w[0] <= prio and not w[2].done() for w in self._waiters):
            self.busy += 1      # nobody of the same or a higher class is waiting ahead of us
        else:
            fut = self._loop.create_future()
            entry = (prio, next(self._seq), fut)
            heapq.heappush(self._waiters, entry)
            try:
                await fut       # the slot is counted as busy by whoever woke us
            except asyncio.CancelledError:
                if fut.done() and not fut.cancelled():
                    self._release()         # woken and cancelled at once: give the slot back
                else:
                    self._waiters.remove(entry)
                    heapq.heapify(self._waiters)
                raise
        s = Slot(self, prio, time.monotonic() - t0)
        self.served[prio] += 1
        self.max_wait_ms[prio] = max(self.max_wait_ms[prio], int(s.t_wait * 1000))
        return s

    def _release(self) -> None:
        """May be called from any thread (a producer thread's end)."""
        loop = self._loop
        if loop is not None and loop.is_running():
            try:
                running = asyncio.get_running_loop()
            except RuntimeError:
                running = None
            if running is not loop:
                loop.call_soon_threadsafe(self._release_now)
                return
        self._release_now()

    def _release_now(self) -> None:
        self.busy -= 1
        self._wake()

    def _wake(self) -> None:
        while self._waiters:
            prio, _, fut = self._waiters[0]
            if fut.done():
                heapq.heappop(self._waiters)
                continue
            if not self._may_take(prio):
                return
            heapq.heappop(self._waiters)
            self.busy += 1
            fut.set_result(None)

    def submit(self, slot: Slot, fn, *args) -> asyncio.Future:
        """Run a blocking fn on this pool's threads; the slot is released when the thread is done (not when an
        awaiting coroutine is cancelled)."""
        fut = asyncio.get_running_loop().run_in_executor(self.executor, fn, *args)
        fut.add_done_callback(lambda _: slot.release())
        return fut

    async def run(self, prio: int, fn, *args):
        """Run a blocking fn in a thread while holding a slot."""
        slot = await self.acquire(prio)
        try:
            fut = self.submit(slot, fn, *args)
        except BaseException:
            slot.release()
            raise
        return await asyncio.shield(fut)

    def status(self) -> dict:
        waiting = [0, 0, 0]
        for p, _, f in self._waiters:
            if not f.done():
                waiting[p] += 1
        names = list(PRIORITIES)
        return {"slots": self.slots, "busy": self.busy, "waiting": dict(zip(names, waiting)),
                "served": dict(zip(names, self.served)), "max_wait_ms": dict(zip(names, self.max_wait_ms))}
