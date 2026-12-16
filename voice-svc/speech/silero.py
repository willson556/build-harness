"""Silero VAD v6.2 (ONNX, MIT) for `WS /stt/stream`: one stateful model per stream, called with 32 ms windows.

The same calling convention as Pipecat's SileroOnnxModel, which the streaming detector was measured with: 512 samples
at 16 kHz (256 at 8 kHz) per call, with the model's recurrent state and the last 64 (32) samples of context carried
from call to call. Returns the speech probability as a (1, 1) array.
"""
from __future__ import annotations

import numpy as np


class Silero:
    def __init__(self, path: str):
        import onnxruntime as ort
        so = ort.SessionOptions()
        so.inter_op_num_threads = 1
        so.intra_op_num_threads = 1
        self.session = ort.InferenceSession(str(path), sess_options=so, providers=["CPUExecutionProvider"])
        self.reset_states()

    def reset_states(self) -> None:
        self._state = np.zeros((2, 1, 128), dtype=np.float32)
        self._context = np.zeros((1, 0), dtype=np.float32)
        self._sr = 0

    def __call__(self, x, sr: int) -> np.ndarray:
        if sr not in (8000, 16000):
            raise ValueError("Silero takes 8000 or 16000 Hz")
        x = np.asarray(x, dtype=np.float32).reshape(1, -1)
        n, ctx = (512, 64) if sr == 16000 else (256, 32)
        if x.shape[1] != n:
            raise ValueError(f"Silero takes {n} samples at {sr} Hz, got {x.shape[1]}")
        if self._sr and self._sr != sr:
            self.reset_states()
        if self._context.shape[1] == 0:
            self._context = np.zeros((1, ctx), dtype=np.float32)
        x = np.concatenate((self._context, x), axis=1)
        out, self._state = self.session.run(None, {"input": x, "state": self._state, "sr": np.array(sr, dtype=np.int64)})
        self._context = x[:, -ctx:]
        self._sr = sr
        return out
