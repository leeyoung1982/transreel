from __future__ import annotations

import os
import re
import subprocess
from dataclasses import dataclass
from typing import Any, Protocol

import numpy as np

_CJK_CHAR_RE = re.compile(r"[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]")
_SENTENCE_END_CHARS = ".!?。！？…"
_CLAUSE_PUNCT_CHARS = ",;:—–，；、、"


def _effective_text_weight(text: str) -> float:
    weight = 0.0
    for ch in text:
        weight += 2.3 if _CJK_CHAR_RE.match(ch) else 1.0
    return weight


def _ends_with_chars(text: str, chars: str) -> bool:
    stripped = text.strip().rstrip("\"”'’)]}")
    return bool(stripped) and stripped[-1] in chars


def _split_long_piece(piece: str, max_weight: float) -> list[str]:
    text = piece.strip()
    if not text:
        return []
    if _effective_text_weight(text) <= max_weight:
        return [text]

    # Try clause boundaries first
    clause_parts = [
        p.strip()
        for p in re.split(r"(?<=[,;:—–，；、])\s*", text)
        if p.strip()
    ]
    if len(clause_parts) > 1:
        grouped: list[str] = []
        buf = ""
        for part in clause_parts:
            sep = "" if (buf and _CJK_CHAR_RE.match(buf[-1]) and _CJK_CHAR_RE.match(part[0])) else " "
            cand = f"{buf}{sep}{part}" if buf else part
            if buf and _effective_text_weight(cand) > max_weight:
                grouped.append(buf)
                buf = part
            else:
                buf = cand
        if buf:
            grouped.append(buf)
        if len(grouped) > 1:
            out: list[str] = []
            for g in grouped:
                out.extend(_split_long_piece(g, max_weight))
            return out

    # Fallback: split near midpoint on whitespace (English) or character weight (CJK)
    words = text.split()
    if len(words) > 1:
        total_w = _effective_text_weight(text)
        target_w = total_w / 2.0
        best_idx = 1
        acc = 0.0
        best_diff = float("inf")
        for idx in range(1, len(words)):
            acc += _effective_text_weight(words[idx - 1]) + (1.0 if idx > 1 else 0.0)
            diff = abs(acc - target_w)
            if diff < best_diff:
                best_diff = diff
                best_idx = idx
        left = " ".join(words[:best_idx]).strip()
        right = " ".join(words[best_idx:]).strip()
        if left and right:
            return _split_long_piece(left, max_weight) + _split_long_piece(right, max_weight)

    mid = max(1, len(text) // 2)
    return _split_long_piece(text[:mid], max_weight) + _split_long_piece(text[mid:], max_weight)


def split_text_into_segments(
    start: float,
    end: float,
    text: str,
    max_weight: float = 78.0,
    max_dur_sec: float = 5.2,
) -> list[dict[str, Any]]:
    cleaned = " ".join((text or "").split()).strip()
    if not cleaned:
        return []
    safe_start = max(0.0, float(start))
    safe_end = max(safe_start + 0.15, float(end))
    dur = safe_end - safe_start
    total_w = _effective_text_weight(cleaned)

    sent_parts = [
        p.strip()
        for p in re.split(r"(?<=[.!?。！？])\s+", cleaned)
        if p.strip()
    ]
    if total_w <= 84.0 and dur <= max_dur_sec and not (len(sent_parts) > 1 and total_w > 60.0):
        return [{"start": round(safe_start, 3), "end": round(safe_end, 3), "text": cleaned}]

    # Merge tiny consecutive sentences up to max_weight, then split oversized sentences
    pieces: list[str] = []
    if len(sent_parts) > 1:
        buf = ""
        for part in sent_parts:
            sep = "" if (buf and _CJK_CHAR_RE.match(buf[-1]) and _CJK_CHAR_RE.match(part[0])) else " "
            cand = f"{buf}{sep}{part}" if buf else part
            if buf and _effective_text_weight(cand) > max_weight:
                pieces.extend(_split_long_piece(buf, max_weight))
                buf = part
            else:
                buf = cand
        if buf:
            pieces.extend(_split_long_piece(buf, max_weight))
    else:
        pieces = _split_long_piece(cleaned, max_weight)

    if len(pieces) <= 1:
        return [{"start": round(safe_start, 3), "end": round(safe_end, 3), "text": cleaned}]

    weights = [max(1.0, float(len(p))) for p in pieces]
    weight_sum = sum(weights)
    cursor = safe_start
    out: list[dict[str, Any]] = []
    for idx, (piece, w) in enumerate(zip(pieces, weights)):
        remaining_count = len(pieces) - idx - 1
        if idx == len(pieces) - 1:
            piece_end = safe_end
        else:
            raw_dur = dur * (w / weight_sum)
            min_left = remaining_count * 0.35
            piece_end = min(safe_end - min_left, max(cursor + 0.35, cursor + raw_dur))
            if piece_end <= cursor:
                piece_end = cursor + 0.35
        out.append({"start": round(cursor, 3), "end": round(piece_end, 3), "text": piece})
        cursor = piece_end
    return out


def split_words_into_segments(
    words: list[tuple[float, float, str]],
    seg_start: float,
    seg_end: float,
    max_weight: float = 78.0,
    max_dur_sec: float = 4.8,
) -> list[dict[str, Any]]:
    normalized = [
        (float(ws), max(float(ws), float(we)), str(wt))
        for ws, we, wt in words
        if str(wt).strip()
    ]
    if not normalized:
        return []

    def emit_buf(buf: list[tuple[float, float, str]]) -> dict[str, Any] | None:
        if not buf:
            return None
        txt = "".join(w[2] for w in buf).strip()
        if not txt:
            return None
        s = max(0.0, buf[0][0])
        e = max(s + 0.15, buf[-1][1])
        return {"start": round(s, 3), "end": round(e, 3), "text": txt}

    out: list[dict[str, Any]] = []
    buf: list[tuple[float, float, str]] = []

    for ws, we, wt in normalized:
        if buf:
            prev_text = "".join(w[2] for w in buf).strip()
            prev_end = buf[-1][1]
            cur_weight = _effective_text_weight(prev_text)
            next_text = ("".join(w[2] for w in buf) + wt).strip()
            next_weight = _effective_text_weight(next_text)
            next_dur = we - buf[0][0]
            pause_gap = ws - prev_end

            if _ends_with_chars(buf[-1][2], _SENTENCE_END_CHARS) and (
                len(buf) >= 2 or cur_weight >= 16.0
            ):
                seg = emit_buf(buf)
                if seg:
                    out.append(seg)
                buf = []
            elif pause_gap >= 0.45 and cur_weight >= 20.0:
                seg = emit_buf(buf)
                if seg:
                    out.append(seg)
                buf = []
            elif next_weight > max_weight or next_dur > max_dur_sec:
                # Search trailing ~45% of buf for best clause punctuation or pause >= 0.18s
                min_split = max(1, int(len(buf) * 0.55))
                best_punct_idx: int | None = None
                best_gap_idx: int | None = None
                best_gap = 0.0
                for idx in range(len(buf) - 1, min_split - 1, -1):
                    if _ends_with_chars(buf[idx - 1][2], _CLAUSE_PUNCT_CHARS):
                        best_punct_idx = idx
                        break
                    gap = buf[idx][0] - buf[idx - 1][1]
                    if gap >= 0.18 and gap > best_gap:
                        best_gap = gap
                        best_gap_idx = idx
                split_idx = best_punct_idx if best_punct_idx is not None else best_gap_idx
                if split_idx is not None and 1 <= split_idx < len(buf):
                    seg = emit_buf(buf[:split_idx])
                    if seg:
                        out.append(seg)
                    buf = buf[split_idx:]
                else:
                    seg = emit_buf(buf)
                    if seg:
                        out.append(seg)
                    buf = []

        buf.append((ws, we, wt))

    tail = emit_buf(buf)
    if tail:
        out.append(tail)

    if not out:
        return [{"start": round(max(0.0, seg_start), 3), "end": round(max(seg_start + 0.15, seg_end), 3), "text": ""}]
    return out


_SILENCE_HALLUCINATIONS = {
    "thank you.",
    "thank you",
    "thanks for watching.",
    "thanks for watching",
    "thanks for listening.",
    "thanks for listening",
    "you",
    "bye.",
    "bye",
    "subtitles by",
    "字幕",
    "谢谢观看",
    "谢谢观看。",
    "感谢观看",
    "感谢观看。",
    "请不吝点赞 订阅 转发 打赏支持明镜与点点栏目",
}


def normalize_language(lang: str | None) -> str | None:
    if not lang:
        return None
    cleaned = lang.strip().lower()
    if not cleaned or cleaned in {"auto", "multi"}:
        return None
    primary = cleaned.replace("_", "-").split("-", 1)[0]
    return primary or None


def is_likely_hallucination(text: str, duration_sec: float) -> bool:
    stripped = text.strip()
    if not stripped:
        return True
    if duration_sec < 1.2:
        low = stripped.lower()
        if low in _SILENCE_HALLUCINATIONS:
            return True
        if low.startswith("subtitles by"):
            return True
    return False


def detect_gpu_name() -> str | None:
    try:
        out = subprocess.check_output(
            ["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=5,
        )
        first = out.strip().splitlines()
        return first[0].strip() if first else None
    except Exception:
        return None


@dataclass
class TranscriptResult:
    text: str
    language: str | None
    duration: float
    segments: list[dict[str, Any]]


class AsrBackend(Protocol):
    def info(self) -> dict[str, Any]: ...

    def transcribe(
        self,
        audio: np.ndarray,
        *,
        language: str | None = None,
        prompt: str | None = None,
        beam_size: int = 5,
        vad_filter: bool = True,
        temperature: float = 0.0,
        word_timestamps: bool = False,
    ) -> TranscriptResult: ...


class FasterWhisperBackend:
    def __init__(
        self,
        model_name: str = "large-v3-turbo",
        device: str = "cuda",
        compute_type: str = "float16",
        model_dir: str | None = None,
        allow_cpu: bool = False,
    ) -> None:
        import ctranslate2
        from faster_whisper import WhisperModel

        cuda_count = ctranslate2.get_cuda_device_count()
        if device == "cuda" and cuda_count == 0:
            if not allow_cpu:
                raise RuntimeError(
                    "CTranslate2 has no CUDA devices (likely CPU-only wheel)."
                )
            device = "cpu"
            if compute_type == "float16":
                compute_type = "int8"

        self.model_name = model_name
        self.device = device
        self.compute_type = compute_type
        self.gpu = detect_gpu_name() if device == "cuda" else None
        model_source = model_name
        if model_dir:
            local_dir = os.path.join(model_dir, f"faster-whisper-{model_name}")
            if os.path.isfile(os.path.join(local_dir, "model.bin")):
                model_source = local_dir
        self._model = WhisperModel(
            model_source,
            device=device,
            compute_type=compute_type,
            download_root=model_dir,
        )

    def info(self) -> dict[str, Any]:
        return {
            "backend": "faster-whisper",
            "device": self.device,
            "compute_type": self.compute_type,
            "model": self.model_name,
            "gpu": self.gpu,
        }

    def transcribe(
        self,
        audio: np.ndarray,
        *,
        language: str | None = None,
        prompt: str | None = None,
        beam_size: int = 5,
        vad_filter: bool = True,
        temperature: float = 0.0,
        word_timestamps: bool = False,
    ) -> TranscriptResult:
        audio_f32 = np.asarray(audio, dtype=np.float32)
        duration = float(len(audio_f32)) / 16000.0
        lang = normalize_language(language)
        transcribe_kwargs: dict[str, Any] = {
            "language": lang,
            "initial_prompt": (prompt or None),
            "beam_size": beam_size,
            "vad_filter": vad_filter,
            "condition_on_previous_text": False,
            "temperature": temperature,
            "word_timestamps": word_timestamps,
        }
        if vad_filter:
            transcribe_kwargs["vad_parameters"] = {"min_silence_duration_ms": 500}
        seg_iter, seg_info = self._model.transcribe(audio_f32, **transcribe_kwargs)
        segments: list[dict[str, Any]] = []
        texts: list[str] = []
        for seg in seg_iter:
            piece = seg.text.strip()
            if piece:
                texts.append(piece)
            if word_timestamps:
                raw_words = getattr(seg, "words", None) or []
                word_tuples = [
                    (float(w.start), float(w.end), str(w.word))
                    for w in raw_words
                    if getattr(w, "word", "")
                ]
                sub_segs = (
                    split_words_into_segments(word_tuples, float(seg.start), float(seg.end))
                    if word_tuples
                    else split_text_into_segments(float(seg.start), float(seg.end), piece)
                )
                for sub in sub_segs:
                    sub_text = str(sub.get("text", "")).strip()
                    if not sub_text:
                        continue
                    segments.append(
                        {
                            "id": len(segments),
                            "start": sub["start"],
                            "end": sub["end"],
                            "text": sub_text,
                        }
                    )
            else:
                segments.append(
                    {
                        "id": len(segments),
                        "start": round(float(seg.start), 3),
                        "end": round(float(seg.end), 3),
                        "text": piece,
                    }
                )
        full_text = " ".join(texts).strip()
        return TranscriptResult(
            text=full_text,
            language=getattr(seg_info, "language", lang),
            duration=float(getattr(seg_info, "duration", duration) or duration),
            segments=segments,
        )


def _resolve_hf_model_id(model_name: str) -> str:
    if "/" in model_name:
        return model_name
    if model_name == "large-v3-turbo":
        return "openai/whisper-large-v3-turbo"
    return f"openai/whisper-{model_name}"


class TransformersWhisperBackend:
    def __init__(
        self,
        model_name: str = "large-v3-turbo",
        device: str = "cuda",
        compute_type: str = "float16",
        model_dir: str | None = None,
        allow_cpu: bool = False,
    ) -> None:
        import torch
        from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor

        has_cuda = torch.cuda.is_available()
        if device == "cuda" and not has_cuda:
            if not allow_cpu:
                raise RuntimeError("PyTorch CUDA is not available.")
            device = "cpu"
            compute_type = "float32"

        hf_id = _resolve_hf_model_id(model_name)
        torch_dtype = torch.float16 if (device == "cuda" and compute_type == "float16") else torch.float32

        self._torch = torch
        self.model_name = model_name
        self.device = device
        self.compute_type = compute_type if device == "cuda" else "float32"
        self.gpu = detect_gpu_name() if device == "cuda" else None

        self._processor = AutoProcessor.from_pretrained(hf_id, cache_dir=model_dir)
        self._model = AutoModelForSpeechSeq2Seq.from_pretrained(
            hf_id,
            torch_dtype=torch_dtype,
            low_cpu_mem_usage=True,
            attn_implementation="sdpa",
            cache_dir=model_dir,
        ).to(device)
        self._model.eval()
        self._dtype = torch_dtype

    def info(self) -> dict[str, Any]:
        return {
            "backend": "transformers",
            "device": self.device,
            "compute_type": self.compute_type,
            "model": self.model_name,
            "gpu": self.gpu,
        }

    def _transcribe_chunk(
        self,
        chunk: np.ndarray,
        *,
        language: str | None,
        prompt: str | None,
        beam_size: int,
        temperature: float,
    ) -> str:
        torch = self._torch
        inputs = self._processor(
            chunk,
            sampling_rate=16000,
            return_tensors="pt",
        )
        input_features = inputs.input_features.to(self.device, dtype=self._dtype)
        gen_kwargs: dict[str, Any] = {
            "task": "transcribe",
            "num_beams": max(1, int(beam_size)),
        }
        if language:
            gen_kwargs["language"] = language
        if temperature and temperature > 0:
            gen_kwargs["do_sample"] = True
            gen_kwargs["temperature"] = float(temperature)
        else:
            gen_kwargs["do_sample"] = False
        if prompt and prompt.strip():
            try:
                gen_kwargs["prompt_ids"] = self._processor.get_prompt_ids(
                    prompt.strip(), return_tensors="pt"
                ).to(self.device)
            except Exception:
                pass

        with torch.inference_mode():
            pred_ids = self._model.generate(input_features, **gen_kwargs)
        text = self._processor.batch_decode(pred_ids, skip_special_tokens=True)
        return (text[0] if text else "").strip()

    def transcribe(
        self,
        audio: np.ndarray,
        *,
        language: str | None = None,
        prompt: str | None = None,
        beam_size: int = 5,
        vad_filter: bool = True,
        temperature: float = 0.0,
        word_timestamps: bool = False,
    ) -> TranscriptResult:
        del vad_filter, word_timestamps
        audio_f32 = np.asarray(audio, dtype=np.float32)
        sr = 16000
        duration = float(len(audio_f32)) / float(sr)
        if len(audio_f32) == 0:
            return TranscriptResult(text="", language=normalize_language(language), duration=0.0, segments=[])

        lang = normalize_language(language)
        chunk_samples = 30 * sr
        if len(audio_f32) <= chunk_samples:
            text = self._transcribe_chunk(
                audio_f32,
                language=lang,
                prompt=prompt,
                beam_size=beam_size,
                temperature=temperature,
            )
            segments = [{"id": 0, "start": 0.0, "end": round(duration, 3), "text": text}] if text else []
            return TranscriptResult(text=text, language=lang, duration=duration, segments=segments)

        segments = []
        texts = []
        for idx, offset in enumerate(range(0, len(audio_f32), chunk_samples)):
            chunk = audio_f32[offset : offset + chunk_samples]
            if len(chunk) < int(0.1 * sr):
                continue
            piece = self._transcribe_chunk(
                chunk,
                language=lang,
                prompt=prompt if idx == 0 else None,
                beam_size=beam_size,
                temperature=temperature,
            )
            if piece:
                texts.append(piece)
                segments.append(
                    {
                        "id": len(segments),
                        "start": round(offset / sr, 3),
                        "end": round((offset + len(chunk)) / sr, 3),
                        "text": piece,
                    }
                )
        return TranscriptResult(
            text=" ".join(texts).strip(),
            language=lang,
            duration=duration,
            segments=segments,
        )


def create_backend() -> AsrBackend:
    choice = os.getenv("ASR_BACKEND", "auto").strip().lower()
    model_name = os.getenv("ASR_MODEL", "large-v3-turbo").strip()
    model_dir = os.getenv("ASR_MODEL_DIR") or None
    device = os.getenv("ASR_DEVICE", "cuda").strip().lower()
    compute_type = os.getenv("ASR_COMPUTE_TYPE", "float16").strip().lower()
    allow_cpu = os.getenv("ASR_ALLOW_CPU", "0").strip() == "1"

    if choice == "faster-whisper":
        return FasterWhisperBackend(model_name, device, compute_type, model_dir, allow_cpu)
    if choice == "transformers":
        return TransformersWhisperBackend(model_name, device, compute_type, model_dir, allow_cpu)

    # auto: prefer faster-whisper CUDA, then PyTorch CUDA transformers
    try:
        import ctranslate2

        if ctranslate2.get_cuda_device_count() > 0 or (device == "cpu" and allow_cpu):
            return FasterWhisperBackend(model_name, device, compute_type, model_dir, allow_cpu)
    except Exception:
        pass

    try:
        import torch

        if torch.cuda.is_available() or (device == "cpu" and allow_cpu):
            return TransformersWhisperBackend(model_name, device, compute_type, model_dir, allow_cpu)
    except Exception as exc:
        raise RuntimeError(f"No GPU ASR backend available: {exc}") from exc

    raise RuntimeError(
        "Neither CUDA CTranslate2 nor CUDA PyTorch is available. Set ASR_ALLOW_CPU=1 to override."
    )
