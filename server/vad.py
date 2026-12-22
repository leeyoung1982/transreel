from __future__ import annotations

from collections import deque
from typing import Protocol

import numpy as np


class VadEngine(Protocol):
    def prob(self, frame_f32_512: np.ndarray) -> float: ...

    def reset(self) -> None: ...


class SileroVadEngine:
    def __init__(self, sample_rate: int = 16000) -> None:
        from silero_vad import load_silero_vad

        self._sample_rate = sample_rate
        self._model = load_silero_vad(onnx=True)
        self._torch = None
        try:
            import torch

            self._torch = torch
        except ImportError:
            pass

    def prob(self, frame_f32_512: np.ndarray) -> float:
        x = np.asarray(frame_f32_512, dtype=np.float32).reshape(-1)
        if self._torch is not None:
            t = self._torch.from_numpy(x)
            return float(self._model(t, self._sample_rate).item())
        return float(self._model(x, self._sample_rate))

    def reset(self) -> None:
        if hasattr(self._model, "reset_states"):
            self._model.reset_states()


class EnergyVadEngine:
    """Lightweight RMS VAD for unit tests without ONNX runtime dependencies."""

    def __init__(self, rms_threshold: float = 0.015) -> None:
        self._threshold = rms_threshold

    def prob(self, frame_f32_512: np.ndarray) -> float:
        x = np.asarray(frame_f32_512, dtype=np.float32)
        if x.size == 0:
            return 0.0
        rms = float(np.sqrt(np.mean(x * x)))
        return 1.0 if rms >= self._threshold else 0.0

    def reset(self) -> None:
        pass


class StreamingUtteranceSegmenter:
    def __init__(
        self,
        vad: VadEngine,
        *,
        sample_rate: int = 16000,
        frame_samples: int = 512,
        speech_threshold: float = 0.45,
        pre_roll_frames: int = 8,
        start_speech_frames: int = 2,
        end_silence_ms: int = 380,
        min_speech_ms: int = 300,
        partial_interval_ms: int = 550,
        min_partial_ms: int = 500,
        soft_max_utterance_ms: int = 5500,
        soft_silence_ms: int = 160,
        max_utterance_ms: int = 8000,
    ) -> None:
        self._vad = vad
        self.sample_rate = sample_rate
        self.frame_samples = frame_samples
        self.speech_threshold = speech_threshold
        self.start_speech_frames = start_speech_frames
        self._ms_per_frame = (frame_samples * 1000.0) / sample_rate
        self._end_silence_frames = max(1, int(round(end_silence_ms / self._ms_per_frame)))
        self._soft_silence_frames = max(1, int(round(soft_silence_ms / self._ms_per_frame)))
        self._min_speech_samples = int(round((min_speech_ms / 1000.0) * sample_rate))
        self._partial_interval_samples = int(round((partial_interval_ms / 1000.0) * sample_rate))
        self._min_partial_samples = int(round((min_partial_ms / 1000.0) * sample_rate))
        self._soft_max_samples = int(round((soft_max_utterance_ms / 1000.0) * sample_rate))
        self._max_utterance_samples = int(round((max_utterance_ms / 1000.0) * sample_rate))
        self._pre_roll: deque[np.ndarray] = deque(maxlen=pre_roll_frames)
        self._byte_remainder = b""
        self._sample_remainder = np.empty(0, dtype=np.float32)
        self._utterance: list[np.ndarray] = []
        self._utterance_samples = 0
        self._last_partial_samples = 0
        self._in_speech = False
        self._consecutive_speech = 0
        self._consecutive_silence = 0

    def reset(self) -> None:
        self._pre_roll.clear()
        self._byte_remainder = b""
        self._sample_remainder = np.empty(0, dtype=np.float32)
        self._utterance.clear()
        self._utterance_samples = 0
        self._last_partial_samples = 0
        self._in_speech = False
        self._consecutive_speech = 0
        self._consecutive_silence = 0
        self._vad.reset()

    def _finish_utterance(self) -> np.ndarray | None:
        if not self._utterance:
            return None
        audio = np.concatenate(self._utterance).astype(np.float32, copy=False)
        self._utterance.clear()
        self._utterance_samples = 0
        self._last_partial_samples = 0
        self._in_speech = False
        self._consecutive_speech = 0
        self._consecutive_silence = 0
        self._pre_roll.clear()
        self._vad.reset()
        if audio.size < self._min_speech_samples:
            return None
        return audio

    def feed_pcm16(self, pcm_bytes: bytes) -> list[tuple[str, np.ndarray]]:
        if not pcm_bytes:
            return []
        buf = self._byte_remainder + pcm_bytes
        even_len = len(buf) - (len(buf) % 2)
        self._byte_remainder = buf[even_len:]
        if even_len == 0:
            return []

        samples = np.frombuffer(buf[:even_len], dtype="<i2").astype(np.float32) / 32768.0
        if self._sample_remainder.size:
            samples = np.concatenate([self._sample_remainder, samples])

        events: list[tuple[str, np.ndarray]] = []
        total = samples.size
        pos = 0
        while pos + self.frame_samples <= total:
            frame = samples[pos : pos + self.frame_samples]
            pos += self.frame_samples
            is_speech = self._vad.prob(frame) >= self.speech_threshold

            if not self._in_speech:
                self._pre_roll.append(frame)
                if is_speech:
                    self._consecutive_speech += 1
                    if self._consecutive_speech >= self.start_speech_frames:
                        self._in_speech = True
                        self._consecutive_silence = 0
                        self._utterance = list(self._pre_roll)
                        self._utterance_samples = sum(f.size for f in self._utterance)
                        self._last_partial_samples = 0
                        self._pre_roll.clear()
                else:
                    self._consecutive_speech = 0
                continue

            self._utterance.append(frame)
            self._utterance_samples += frame.size
            if is_speech:
                self._consecutive_silence = 0
            else:
                self._consecutive_silence += 1

            if (
                self._consecutive_silence >= self._end_silence_frames
                or (
                    self._utterance_samples >= self._soft_max_samples
                    and self._consecutive_silence >= self._soft_silence_frames
                )
                or self._utterance_samples >= self._max_utterance_samples
            ):
                audio = self._finish_utterance()
                if audio is not None:
                    events.append(("final", audio))
                continue

            if (
                self._utterance_samples >= self._min_partial_samples
                and (self._utterance_samples - self._last_partial_samples) >= self._partial_interval_samples
            ):
                self._last_partial_samples = self._utterance_samples
                events.append(("partial", np.concatenate(self._utterance).astype(np.float32, copy=False)))

        self._sample_remainder = samples[pos:].copy()
        return events

    def flush(self) -> np.ndarray | None:
        if not self._in_speech:
            self.reset()
            return None
        audio = self._finish_utterance()
        self._byte_remainder = b""
        self._sample_remainder = np.empty(0, dtype=np.float32)
        return audio
