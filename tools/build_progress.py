"""A tqdm-like wrapper that shows its bar in build (the build web app). No dependency; a no-op outside build.

    from build_progress import track          # ~/.local/lib/build is on PYTHONPATH inside build sessions
    for item in track(items, "resizing"):     # like tqdm(items, desc="resizing")
        ...
    with track(total=500, desc="download") as bar:
        bar.update(10)

It writes one JSON line per update (at most four a second) to the file named by $BUILD_PROGRESS.
"""
import json, os, time

_PATH = os.environ.get('BUILD_PROGRESS', '')


class track:
    def __init__(self, iterable=None, desc='', total=None, id='main'):
        self.it, self.label, self.id, self.n, self._last = iterable, str(desc)[:80], str(id)[:40], 0, 0.0
        if total is None and iterable is not None:
            try:
                total = len(iterable)
            except TypeError:
                total = None
        self.total = total
        self._emit(start=True)

    def _emit(self, force=False, **extra):
        now = time.time()
        if not _PATH or (not force and not extra and now - self._last < 0.25):
            return
        self._last = now
        rec = {'id': self.id, 't': now, **extra}
        if self.label:
            rec['label'] = self.label
        if 'done' not in extra and 'start' not in extra:
            rec['n'] = self.n
            if self.total:
                rec['total'] = self.total
        try:
            with open(_PATH, 'a') as f:
                f.write(json.dumps(rec, separators=(',', ':')) + '\n')
        except OSError:
            pass

    def update(self, n=1):
        self.n += n
        self._emit(force=bool(self.total) and self.n >= self.total)

    def set_description(self, desc):
        self.label = str(desc)[:80]

    def close(self, ok=True):
        self._emit(done=True, ok=ok)

    def __iter__(self):
        ok = False
        try:
            for x in self.it:
                yield x
                self.update(1)
            ok = True
        finally:
            self.close(ok)

    def __enter__(self):
        return self

    def __exit__(self, exc_type, *_):
        self.close(exc_type is None)


tqdm = track  # `from build_progress import tqdm` for a drop-in feel
