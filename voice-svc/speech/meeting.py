"""Meeting mode's speech: words, who spoke them, and voice fingerprints (moved here from tools/meeting-transcribe's
meeting-svc on 2026-12-16; Ben's card: "Into voice-svc, Parakeet"). build calls it as MEETING_SVC:

POST /utt[?prompt=...]   body = one utterance (any format ffmpeg reads)
                         -> {text, emb: [192 floats, unit length], dur, ms, parts?}
                         text and word times from Parakeet (the service's STT; `prompt`, a spelling list, is accepted and
                         ignored: Parakeet takes none), emb = NeMo TitaNet-small fingerprint of the whole clip. parts (only
                         when the clip holds two or more voices): pyannote segmentation-3.0 finds who speaks when inside the
                         clip (overlap-aware), each word goes to the voice speaking it, consecutive words of one voice make a
                         part: [{start, end, text, voice, emb|null, secs, overlap}]; emb from where that voice speaks alone
                         (null under MIN_VOICE_S s alone); overlap = part of it spoken over someone else.
POST /cluster            {embs: [[...], ...], threshold?: 0.5, n?: 0} -> {labels: [int, ...]} (sherpa-onnx FastClustering;
                         n > 0 bisects the threshold for that many speakers)

activity(), split() and cluster() are meeting-svc's code unchanged (its study: tools/meeting-transcribe/study-diarization);
only the words come from Parakeet's token times instead of Whisper's word times. TitaNet and the segmentation model load on
the first meeting request and are dropped after MEETING_IDLE_S (900) without one; Parakeet is the service's own, always loaded.
"""
from __future__ import annotations

import gc
import threading
import time
from dataclasses import dataclass

import numpy as np

SR = 16000
WIN, SHIFT = 160000, 270           # segmentation window (10 s) and frame shift (16.9 ms) of pyannote segmentation-3.0
PS = [(), (0,), (1,), (2,), (0, 1), (0, 2), (1, 2)]  # its powerset classes: 3 local speakers, at most 2 at once
MIN_CLIP_S = 2.0                   # shorter clips are one voice (too short to split usefully)
MIN_VOICE_S = 1.0                  # a voice needs this much speech on its own for a fingerprint
LINK_COS = 0.7                     # two unlinked voices of one clip this alike are the same person


@dataclass
class Word:
    start: float
    end: float
    word: str                      # with its leading space, as Whisper's words were ("".join(...) is the text)


def parakeet_words(asr, x: np.ndarray) -> tuple[str, list[Word]]:
    """Text and word times from the Parakeet engine (speech/engines.py Parakeet), long clips cut as /stt cuts them."""
    from .engines import parakeet_pieces
    words: list[Word] = []
    off = 0.0
    texts = []
    for piece in parakeet_pieces(x):
        if len(piece) >= 1600 and float(np.sqrt((piece ** 2).mean())) >= 1e-4:
            r = asr.decode(piece)          # engines.Parakeet.decode: retried once when speech came back empty
            texts.append(r.text.strip())
            toks, ts, du = list(r.tokens), list(r.timestamps), list(getattr(r, "durations", []) or [])
            for i, tok in enumerate(toks):
                t0 = off + float(ts[i]) if i < len(ts) else off
                t1 = t0 + (float(du[i]) if i < len(du) and du[i] > 0 else 0.08)
                if i == 0 or not words or tok.startswith(" "):    # a new word (and the first token of every piece)
                    words.append(Word(t0, t1, tok if tok.startswith(" ") else " " + tok))
                else:
                    words[-1].word += tok
                    words[-1].end = max(words[-1].end, t1)
        off += len(piece) / SR
    return " ".join(t for t in texts if t).strip(), words


def fingerprint(ext, x):
    st = ext.create_stream()
    st.accept_waveform(SR, x)
    st.input_finished()
    e = np.array(ext.compute(st), dtype=np.float32)
    return e / (np.linalg.norm(e) or 1)


def runs(v):
    """(start, end) of the True runs of a bool array"""
    d = np.diff(np.concatenate([[0], v.astype(np.int8), [0]]))
    return list(zip(np.nonzero(d == 1)[0], np.nonzero(d == -1)[0]))


def activity(seg, x):
    """Who speaks when inside a clip: bool [frames, voices] on one SHIFT grid. Clips over 10 s get half-overlapping windows;
    a window's local speakers are linked to the previous window's by agreeing in the shared stretch."""
    n, nf = len(x), len(x) // SHIFT
    starts = [0] if n <= WIN else [int(round(v)) for v in np.linspace(0, n - WIN, int(np.ceil((n - WIN) / (WIN / 2))) + 1)]
    wins = []
    for a in starts:
        w = x[a:a + WIN]
        pad = np.zeros(WIN, np.float32)
        pad[:len(w)] = w
        cls = seg.run(None, {"x": pad[None, None, :]})[0][0].argmax(-1)
        act = np.zeros((len(cls), 3), bool)
        for c, ks in enumerate(PS):
            for k in ks:
                act[cls == c, k] = True
        wins.append((int(round(a / SHIFT)), act[:max(1, min(len(act), (n - a) // SHIFT))]))
    G, maps, prev = 0, [], None
    for off, act in wins:
        m = {}
        if prev is not None:
            poff, pact, pm = prev
            lo, hi = off, min(poff + len(pact), off + len(act))
            pairs = []
            for j in range(3):
                for k, g in pm.items():
                    agree = int((act[lo - off:hi - off, j] & pact[lo - poff:hi - poff, k]).sum()) if hi > lo else 0
                    if agree >= 12:
                        pairs.append((agree, j, g))
            for _, j, g in sorted(pairs, reverse=True):
                if j not in m and g not in m.values():
                    m[j] = g
        for j in range(3):
            if j not in m and act[:, j].sum() >= 6:
                m[j] = G
                G += 1
        maps.append(m)
        prev = (off, act, m)
    A = np.zeros((nf, G), bool)
    if not G or not nf:
        return A
    centers = np.array([off + len(act) / 2 for off, act in wins])
    owner = np.abs(np.arange(nf)[:, None] - centers[None, :]).argmin(1)  # each frame from the window it is most central in
    for wi, (off, act) in enumerate(wins):
        f = np.nonzero(owner == wi)[0]
        f = f[(f - off >= 0) & (f - off < len(act))]
        for j, g in maps[wi].items():
            A[f, g] |= act[f - off, j]
    # tidy: close gaps under 0.25 s, drop blips under 0.15 s
    for g in range(G):
        col = A[:, g]
        r = runs(col)
        for (_, e0), (s1, _) in zip(r, r[1:]):
            if s1 - e0 < 15:
                col[e0:s1] = True
        for s0, e0 in runs(col):
            if e0 - s0 < 9:
                col[s0:e0] = False
    return A


def split(x, words, ext, seg):
    """Parts of a clip by voice (see the module doc), or None when it is one voice."""
    A = activity(seg, x)
    A = A[:, A.sum(0) * SHIFT / SR >= 0.3]
    if A.shape[1] < 2:
        return None

    def prints(A):
        cnt = A.sum(1)
        out = []
        for v in range(A.shape[1]):
            solo = A[:, v] & (cnt == 1)
            secs = float(solo.sum() * SHIFT / SR)
            e = None
            if secs >= MIN_VOICE_S:
                idx = (np.nonzero(solo)[0][:, None] * SHIFT + np.arange(SHIFT)).ravel()
                e = fingerprint(ext, x[idx[idx < len(x)]])
            out.append((e, secs))
        return out

    P = prints(A)
    # one person cut in two (windows that did not link): merge voices that sound alike
    merged = True
    while merged and A.shape[1] > 1:
        merged = False
        for i in range(A.shape[1]):
            for j in range(i + 1, A.shape[1]):
                if P[i][0] is not None and P[j][0] is not None and float(P[i][0] @ P[j][0]) >= LINK_COS:
                    A[:, i] |= A[:, j]
                    A = np.delete(A, j, axis=1)
                    P = prints(A)
                    merged = True
                    break
            if merged:
                break
    if A.shape[1] < 2:
        return None
    cnt, nf = A.sum(1), len(A)
    spoken = np.nonzero(cnt)[0]
    lab = []
    for w in words:
        a = min(int(w.start * SR / SHIFT), nf - 1)
        b = min(max(int(np.ceil(w.end * SR / SHIFT)), a + 1), nf)
        cov = A[a:b].sum(0)
        if cov.max() > 0:
            v = int(cov.argmax())
        elif len(spoken):
            v = int(A[spoken[np.abs(spoken - (a + b) // 2).argmin()]].argmax())
        else:
            v = 0
        lab.append([v, float((cnt[a:b] >= 2).mean()) * max(0.0, w.end - w.start), w])
    for i in range(1, len(lab) - 1):  # a one-word flicker does not split
        if lab[i][0] != lab[i - 1][0] and lab[i + 1][0] == lab[i - 1][0]:
            lab[i][0] = lab[i - 1][0]
    parts = []
    for v, ov, w in lab:
        if not parts or parts[-1]["v"] != v:
            parts.append({"v": v, "words": [], "ov": 0.0})
        parts[-1]["words"].append(w)
        parts[-1]["ov"] += ov
    # a blip under 1 s from a voice too short for a fingerprint can't be named anyway: it stays with the part next to it
    # (in testing these were mostly one reader's tone changing, not a second person)
    i = 0
    while len(parts) > 1 and i < len(parts):
        p = parts[i]
        if P[p["v"]][0] is None and p["words"][-1].end - p["words"][0].start < 1.0:
            k = i - 1 if i > 0 else i + 1
            if k < i:
                parts[k]["words"] += p["words"]
            else:
                parts[k]["words"] = p["words"] + parts[k]["words"]
            parts[k]["ov"] += p["ov"]
            parts.pop(i)
            if 0 < i < len(parts) and parts[i - 1]["v"] == parts[i]["v"]:  # the neighbours are now one run
                parts[i - 1]["words"] += parts[i]["words"]
                parts[i - 1]["ov"] += parts[i]["ov"]
                parts.pop(i)
            i = max(0, i - 1)
            continue
        i += 1
    if len({p["v"] for p in parts}) < 2:
        return None
    order = list(dict.fromkeys(p["v"] for p in parts))
    out = []
    for p in parts:
        e, secs = P[p["v"]]
        s0, e0 = p["words"][0].start, p["words"][-1].end
        out.append({"start": round(float(s0), 2), "end": round(float(e0), 2), "text": "".join(w.word for w in p["words"]).strip(),
                    "voice": order.index(p["v"]), "emb": None if e is None else [round(float(v), 5) for v in e],
                    "secs": round(secs, 2), "overlap": bool(p["ov"] >= 0.5 or p["ov"] >= 0.3 * max(0.01, e0 - s0))})
    return out


def cluster(embs, threshold, n):
    import sherpa_onnx
    X = np.asarray(embs, dtype=np.float32)
    if len(X) == 0:
        return []
    if len(X) == 1:
        return [0]
    if n >= len(X):
        return list(range(len(X)))

    def run(t):
        return [int(v) for v in sherpa_onnx.FastClustering(sherpa_onnx.FastClusteringConfig(num_clusters=-1, threshold=t))(X)]

    lab = run(threshold)
    if n > 0 and len(set(lab)) != n:  # higher threshold = fewer speakers
        lo, hi, best = 0.05, 1.9, lab
        for _ in range(12):
            mid = (lo + hi) / 2
            got = run(mid)
            k = len(set(got))
            if abs(k - n) < abs(len(set(best)) - n) or (k == n):
                best = got
            if k == n:
                break
            lo, hi = (mid, hi) if k > n else (lo, mid)
        lab = best
    return lab


class MeetingModels:
    """TitaNet + segmentation, loaded on first use, dropped after `idle_s` without a meeting request."""

    def __init__(self, s, idle_s: float = 900):
        self.s, self.idle_s = s, idle_s
        self.emb = self.seg = None
        self.last = 0.0
        self.lock = threading.Lock()
        self._reaper = None

    def get(self):
        with self.lock:
            self.last = time.time()
            if self.emb is None:
                from . import models
                import onnxruntime as ort
                import sherpa_onnx
                t = time.time()
                models.ensure("titanet", self.s)
                models.ensure("segmentation", self.s)
                emb = sherpa_onnx.SpeakerEmbeddingExtractor(
                    sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(self.s.titanet_model), num_threads=2))
                o = ort.SessionOptions()
                o.intra_op_num_threads = 2
                o.inter_op_num_threads = 1
                seg = ort.InferenceSession(str(self.s.segment_model), o, providers=["CPUExecutionProvider"])
                self.emb, self.seg = emb, seg       # both or neither: a failed load leaves nothing half there
                print(f"speech: meeting models (TitaNet + segmentation) loaded in {time.time() - t:.1f} s", flush=True)
                if self._reaper is None:
                    self._reaper = threading.Thread(target=self._reap, daemon=True, name="meeting-reaper")
                    self._reaper.start()
            return self.emb, self.seg

    def _reap(self):
        while True:
            time.sleep(30)
            self.drop_if_idle()

    def drop_if_idle(self, now: float | None = None) -> bool:
        with self.lock:
            if self.emb is not None and (now or time.time()) - self.last > self.idle_s:
                self.emb = self.seg = None
                gc.collect()
                print("speech: meeting models dropped (idle)", flush=True)
                return True
        return False

    @property
    def loaded(self) -> bool:
        return self.emb is not None


def utterance(asr, mm: MeetingModels, x: np.ndarray) -> dict:
    """POST /utt's answer for 16 kHz float audio (runs in an STT pool thread)."""
    dur = len(x) / SR
    if dur < 0.2:
        return {"text": "", "emb": None, "dur": round(dur, 2), "ms": 0}
    t = time.time()
    ext, seg = mm.get()
    text, words = parakeet_words(asr, x)
    e = fingerprint(ext, x)
    parts = None
    if dur >= MIN_CLIP_S and len(words) >= 2:
        try:
            parts = split(x, words, ext, seg)
        except Exception as err:  # noqa: BLE001 - a failed split leaves the clip whole
            print(f"speech: meeting split failed ({err!r})", flush=True)
    mm.last = time.time()
    out = {"text": text, "emb": [round(float(v), 5) for v in e], "dur": round(dur, 2), "ms": int((time.time() - t) * 1000)}
    if parts:
        out["parts"] = parts
    return out
