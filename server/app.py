from __future__ import annotations

import asyncio
import json
import math
import os
import re
import sys
import tempfile
import time
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable
from urllib.parse import urlparse

import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import PlainTextResponse, StreamingResponse
from pydantic import BaseModel

from backends import (
    AsrBackend,
    create_backend,
    is_likely_hallucination,
    normalize_language,
)
from vad import SileroVadEngine, StreamingUtteranceSegmenter

_ALLOWED_MEDIA_HOST_SUFFIXES = (
    "youtube.com",
    "youtu.be",
    "x.com",
    "twitter.com",
    "video.twimg.com",
    "pbs.twimg.com",
    "vimeo.com",
    "bilibili.com",
)


def validate_media_url(raw_url: str) -> str:
    url = (raw_url or "").strip()
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower().rstrip(".")
    if parsed.scheme != "https" or not host:
        raise HTTPException(status_code=400, detail="Only https:// media URLs are supported.")
    if not any(host == suffix or host.endswith(f".{suffix}") for suffix in _ALLOWED_MEDIA_HOST_SUFFIXES):
        raise HTTPException(status_code=400, detail=f"Unsupported media host: {host}")
    return url


def is_direct_media_url(url: str) -> bool:
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    path = (parsed.path or "").lower()
    if host.endswith("video.twimg.com"):
        return True
    return path.endswith((".mp4", ".m4a", ".mp3", ".wav", ".ogg", ".webm", ".opus", ".m3u8"))


class TranscribeUrlRequest(BaseModel):
    url: str
    language: str | None = None
    prompt: str | None = None
    max_duration_sec: int = 600


class TranscribeUrlStreamRequest(BaseModel):
    url: str
    language: str | None = None
    prompt: str | None = None
    start_sec: float = 0.0
    first_chunk_sec: float = 35.0
    chunk_sec: float = 60.0
    max_total_sec: int = 7200


_server_logs: deque[str] = deque(maxlen=200)
_QUERY_URL_RE = re.compile(r"(https?://[^\s\"'<>?]+)\?[^\s\"'<>]+")


def _log_event(msg: str) -> None:
    cleaned = _QUERY_URL_RE.sub(r"\1?...", msg)
    stamp = time.strftime("%H:%M:%S")
    line = f"[{stamp}] {cleaned}"
    _server_logs.append(line)
    print(line, flush=True)


@dataclass
class ResolvedMedia:
    url: str
    duration: float | None = None
    user_agent: str | None = None
    headers: dict[str, str] = field(default_factory=dict)


_RESOLVED_CACHE_TTL_SEC = 600.0
_RESOLVED_CACHE_MAX = 64
_resolved_media_cache: dict[str, tuple[float, ResolvedMedia]] = {}


_TRANSIENT_NET_RE = re.compile(
    r"temporary failure in name resolution|connection timed out|timed out|connection reset|network is unreachable",
    re.IGNORECASE,
)


def _is_transient_net_error(detail: str) -> bool:
    return bool(_TRANSIENT_NET_RE.search(detail or ""))


async def resolve_media_source(url: str, force_refresh: bool = False) -> tuple[ResolvedMedia, bool]:
    safe_url = validate_media_url(url)
    if is_direct_media_url(safe_url):
        return ResolvedMedia(url=safe_url), False

    now = time.monotonic()
    if not force_refresh:
        cached = _resolved_media_cache.get(safe_url)
        if cached and now - cached[0] < _RESOLVED_CACHE_TTL_SEC:
            _log_event(
                f"[resolve] cache-hit url={safe_url} dur={cached[1].duration} hls={'.m3u8' in cached[1].url.lower()}"
            )
            return cached[1], True

    t0 = time.monotonic()
    # Use --print instead of --dump-single-json (~20x faster on YouTube).
    cmd = [
        sys.executable,
        "-m",
        "yt_dlp",
        "--no-playlist",
        "--no-warnings",
        "--socket-timeout",
        "15",
        "-f",
        "bestaudio[protocol^=http]/bestaudio/worst[height<=480]/best",
        "--print",
        "duration",
        "--print",
        "url",
        "--print",
        "%(http_headers)j",
        safe_url,
    ]
    proc = None
    stdout = b""
    stderr = b""
    for attempt in range(2):
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        try:
            stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=30.0)
        except asyncio.CancelledError:
            try:
                proc.kill()
            except ProcessLookupError:
                pass
            raise
        except asyncio.TimeoutError as exc:
            try:
                proc.kill()
            except ProcessLookupError:
                pass
            _log_event(f"[resolve] timeout url={safe_url}")
            raise HTTPException(status_code=504, detail="Media URL resolution timed out.") from exc

        if proc.returncode == 0:
            break
        detail = stderr.decode("utf-8", errors="replace").strip()[:240]
        if attempt == 0 and _is_transient_net_error(detail):
            _log_event(f"[resolve] transient retry url={safe_url} detail={detail[:100]}")
            await asyncio.sleep(0.7)
            continue
        _log_event(f"[resolve] error rc={proc.returncode} url={safe_url} detail={detail[:120]}")
        raise HTTPException(
            status_code=400,
            detail=f"Failed to resolve media URL: {detail or 'yt-dlp failed'}",
        )

    lines = [ln.strip() for ln in stdout.decode("utf-8", errors="replace").splitlines()]
    duration: float | None = None
    if len(lines) >= 1 and lines[0] and lines[0].upper() != "NA":
        try:
            val = float(lines[0])
            if val > 0:
                duration = val
        except ValueError:
            duration = None

    stream_url = lines[1] if len(lines) >= 2 else ""
    if not stream_url.startswith(("https://", "http://")):
        raise HTTPException(status_code=400, detail="Failed to extract playable stream URL.")

    headers: dict[str, str] = {}
    hdr_raw = lines[2] if len(lines) >= 3 else ""
    if hdr_raw and hdr_raw.upper() != "NA":
        try:
            parsed_hdrs = json.loads(hdr_raw)
            if isinstance(parsed_hdrs, dict):
                headers = {
                    str(k): str(v)
                    for k, v in parsed_hdrs.items()
                    if isinstance(k, str) and isinstance(v, (str, int, float))
                }
        except json.JSONDecodeError:
            headers = {}
    user_agent = next(
        (v for k, v in headers.items() if k.lower() == "user-agent" and v),
        None,
    )
    resolved = ResolvedMedia(
        url=stream_url,
        duration=duration,
        user_agent=user_agent,
        headers=headers,
    )

    elapsed_ms = int((time.monotonic() - t0) * 1000)
    parsed_stream = urlparse(stream_url)
    _log_event(
        f"[resolve] ok host={parsed_stream.hostname} hls={'.m3u8' in parsed_stream.path.lower()} dur={duration} hdrs={len(headers)} refresh={force_refresh} ms={elapsed_ms}"
    )

    if len(_resolved_media_cache) >= _RESOLVED_CACHE_MAX and safe_url not in _resolved_media_cache:
        oldest_key = next(iter(_resolved_media_cache))
        _resolved_media_cache.pop(oldest_key, None)
    _resolved_media_cache[safe_url] = (now, resolved)
    return resolved, False


async def _ffmpeg_decode_slice(
    source: str,
    start_sec: float,
    duration_sec: float,
    user_agent: str | None = None,
    headers: dict[str, str] | None = None,
    output_seek: bool = False,
    timeout: float = 55.0,
) -> np.ndarray:
    t0 = time.monotonic()
    cmd = ["ffmpeg", "-nostdin", "-loglevel", "error"]
    is_http = source.startswith(("http://", "https://"))
    if user_agent:
        cmd.extend(["-user_agent", user_agent])
    if is_http and headers:
        header_lines = [
            f"{k}: {v}"
            for k, v in headers.items()
            if k.lower() != "user-agent" and v
        ]
        if header_lines:
            cmd.extend(["-headers", "\r\n".join(header_lines) + "\r\n"])
    if is_http and ".m3u8" not in source.lower():
        cmd.extend(["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "2"])
    if start_sec > 0.0 and not output_seek:
        cmd.extend(["-ss", f"{start_sec:.3f}"])
    cmd.extend(["-i", source])
    if start_sec > 0.0 and output_seek:
        cmd.extend(["-ss", f"{start_sec:.3f}"])
    cmd.extend(
        [
            "-t",
            f"{duration_sec:.3f}",
            "-vn",
            "-f",
            "f32le",
            "-ac",
            "1",
            "-ar",
            "16000",
            "pipe:1",
        ]
    )
    stdout = b""
    stderr = b""
    rc = 0
    for attempt in range(2):
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        try:
            stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=timeout)
        except asyncio.CancelledError:
            try:
                proc.kill()
            except ProcessLookupError:
                pass
            raise
        except asyncio.TimeoutError as exc:
            try:
                proc.kill()
            except ProcessLookupError:
                pass
            elapsed_ms = int((time.monotonic() - t0) * 1000)
            _log_event(
                f"[ffmpeg] timeout start={start_sec:.1f} dur={duration_sec:.1f} out_seek={output_seek} ms={elapsed_ms}"
            )
            raise HTTPException(status_code=504, detail="ffmpeg slice decode timed out.") from exc

        rc = proc.returncode or 0
        if rc == 0:
            break
        detail = stderr.decode("utf-8", errors="replace").strip()[:200]
        if attempt == 0 and _is_transient_net_error(detail):
            _log_event(
                f"[ffmpeg] transient retry start={start_sec:.1f} dur={duration_sec:.1f} stderr={detail[:100]}"
            )
            await asyncio.sleep(0.6)
            continue
        elapsed_ms = int((time.monotonic() - t0) * 1000)
        _log_event(
            f"[ffmpeg] fail rc={rc} start={start_sec:.1f} dur={duration_sec:.1f} out_seek={output_seek} bytes={len(stdout)} ms={elapsed_ms} stderr={detail[:120]}"
        )
        raise HTTPException(
            status_code=400,
            detail=f"Failed to decode audio slice: {detail or 'invalid media'}",
        )

    elapsed_ms = int((time.monotonic() - t0) * 1000)
    if not stdout:
        detail = stderr.decode("utf-8", errors="replace").strip()[:120]
        _log_event(
            f"[ffmpeg] empty rc=0 start={start_sec:.1f} dur={duration_sec:.1f} out_seek={output_seek} bytes=0 ms={elapsed_ms} stderr={detail}"
        )
        return np.zeros(0, dtype=np.float32)
    return np.frombuffer(stdout, dtype="<f4").copy()


async def _ytdlp_download_slice(
    safe_url: str,
    start_sec: float,
    duration_sec: float,
    timeout: float = 55.0,
) -> np.ndarray:
    t0 = time.monotonic()
    end_sec = max(start_sec + 1.0, start_sec + duration_sec)
    with tempfile.TemporaryDirectory(prefix="butea-slice-") as tmpdir:
        out_tpl = os.path.join(tmpdir, "slice.%(ext)s")
        cmd = [
            sys.executable,
            "-m",
            "yt_dlp",
            "--no-playlist",
            "--no-warnings",
            "--socket-timeout",
            "15",
            "-f",
            "bestaudio[protocol^=http]/bestaudio/worst[height<=480]/best",
            "--download-sections",
            f"*{start_sec:.3f}-{end_sec:.3f}",
            "-o",
            out_tpl,
            safe_url,
        ]
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        try:
            _stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=timeout)
        except asyncio.CancelledError:
            try:
                proc.kill()
            except ProcessLookupError:
                pass
            raise
        except asyncio.TimeoutError as exc:
            try:
                proc.kill()
            except ProcessLookupError:
                pass
            _log_event(f"[ytdlp-slice] timeout start={start_sec:.1f} end={end_sec:.1f}")
            raise HTTPException(status_code=504, detail="yt-dlp slice download timed out.") from exc

        downloaded = [
            os.path.join(tmpdir, name)
            for name in os.listdir(tmpdir)
            if not name.endswith((".part", ".ytdl"))
        ]
        elapsed_ms = int((time.monotonic() - t0) * 1000)
        if proc.returncode != 0 or not downloaded:
            detail = stderr.decode("utf-8", errors="replace").strip()[:200]
            _log_event(
                f"[ytdlp-slice] fail rc={proc.returncode} start={start_sec:.1f} end={end_sec:.1f} ms={elapsed_ms} stderr={detail[:120]}"
            )
            raise HTTPException(
                status_code=400,
                detail=f"Failed to download audio slice: {detail or 'yt-dlp returned no file'}",
            )
        downloaded.sort(key=lambda p: os.path.getsize(p), reverse=True)
        size = os.path.getsize(downloaded[0])
        if size <= 0:
            _log_event(f"[ytdlp-slice] empty file start={start_sec:.1f} end={end_sec:.1f} ms={elapsed_ms}")
            return np.zeros(0, dtype=np.float32)
        _log_event(
            f"[ytdlp-slice] ok start={start_sec:.1f} end={end_sec:.1f} bytes={size} ms={elapsed_ms}"
        )
        return await _ffmpeg_decode_source(
            downloaded[0],
            max_duration_sec=int(math.ceil(duration_sec + 5.0)),
        )


def advance_chunk_cursor(
    cursor: float,
    actual_dur: float,
    window_sec: float,
    segments: list[dict[str, Any]],
    total_duration: float | None = None,
) -> tuple[list[dict[str, Any]], float, bool]:
    shifted: list[dict[str, Any]] = []
    for seg in segments:
        text = str(seg.get("text", "")).strip()
        if not text:
            continue
        rel_start = max(0.0, float(seg.get("start", 0.0)))
        rel_end = max(rel_start + 0.1, float(seg.get("end", rel_start + 1.0)))
        shifted.append(
            {
                "id": int(seg.get("id", len(shifted))),
                "start": round(cursor + rel_start, 3),
                "end": round(cursor + rel_end, 3),
                "text": text,
                "_rel_start": rel_start,
                "_rel_end": rel_end,
            }
        )

    eof_reached = actual_dur < max(0.5, window_sec - 1.2) or (
        total_duration is not None and cursor + actual_dur >= total_duration - 0.5
    )

    if eof_reached:
        cleaned = [
            {"id": s["id"], "start": s["start"], "end": s["end"], "text": s["text"]}
            for s in shifted
        ]
        return cleaned, round(cursor + actual_dur, 3), True

    if (
        len(shifted) >= 2
        and (actual_dur - shifted[-1]["_rel_end"]) < 0.8
        and shifted[-1]["_rel_start"] > actual_dur * 0.35
    ):
        shifted.pop()
        rel_cut = shifted[-1]["_rel_end"]
    elif len(shifted) >= 1 and shifted[-1]["_rel_end"] >= actual_dur * 0.45:
        rel_cut = shifted[-1]["_rel_end"]
    else:
        rel_cut = max(5.0, actual_dur - 1.5)

    min_advance = min(actual_dur, max(5.0, actual_dur * 0.45))
    rel_cut = max(rel_cut, min_advance)
    cleaned = [
        {"id": s["id"], "start": s["start"], "end": s["end"], "text": s["text"]}
        for s in shifted
    ]
    return cleaned, round(cursor + rel_cut, 3), False


def _format_ts(seconds: float, comma: bool = True) -> str:
    ms_total = max(0, int(round(seconds * 1000)))
    hh = ms_total // 3_600_000
    mm = (ms_total % 3_600_000) // 60_000
    ss = (ms_total % 60_000) // 1000
    ms = ms_total % 1000
    sep = "," if comma else "."
    return f"{hh:02d}:{mm:02d}:{ss:02d}{sep}{ms:03d}"


def _format_srt(segments: list[dict[str, Any]]) -> str:
    lines: list[str] = []
    for idx, seg in enumerate(segments, start=1):
        text = str(seg.get("text", "")).strip()
        if not text:
            continue
        start = _format_ts(float(seg.get("start", 0.0)), comma=True)
        end = _format_ts(float(seg.get("end", 0.0)), comma=True)
        lines.append(f"{idx}\n{start} --> {end}\n{text}")
    return "\n\n".join(lines) + ("\n" if lines else "")


def _format_vtt(segments: list[dict[str, Any]]) -> str:
    lines: list[str] = ["WEBVTT", ""]
    for seg in segments:
        text = str(seg.get("text", "")).strip()
        if not text:
            continue
        start = _format_ts(float(seg.get("start", 0.0)), comma=False)
        end = _format_ts(float(seg.get("end", 0.0)), comma=False)
        lines.append(f"{start} --> {end}\n{text}\n")
    return "\n".join(lines)


async def _ffmpeg_decode_source(source: str, max_duration_sec: int | None = None) -> np.ndarray:
    cmd = ["ffmpeg", "-nostdin", "-loglevel", "error"]
    if max_duration_sec is not None:
        cmd.extend(["-t", str(max_duration_sec)])
    cmd.extend(["-i", source, "-f", "f32le", "-ac", "1", "-ar", "16000", "pipe:1"])
    proc = await asyncio.create_subprocess_exec(
        *cmd,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=75.0)
    except asyncio.TimeoutError as exc:
        try:
            proc.kill()
        except ProcessLookupError:
            pass
        raise HTTPException(status_code=504, detail="ffmpeg decode timed out.") from exc
    if proc.returncode != 0 or not stdout:
        detail = stderr.decode("utf-8", errors="replace").strip()[:200]
        raise HTTPException(
            status_code=400,
            detail=f"Failed to decode audio: {detail or 'invalid media'}",
        )
    return np.frombuffer(stdout, dtype="<f4").copy()


async def decode_audio_to_f32(raw_bytes: bytes, suffix: str = "") -> np.ndarray:
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="Uploaded audio file is empty.")

    tmp_path = ""
    try:
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix or ".audio") as tmp:
            tmp.write(raw_bytes)
            tmp_path = tmp.name
        return await _ffmpeg_decode_source(tmp_path)
    finally:
        if tmp_path:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


async def decode_media_url_to_f32(url: str, max_duration_sec: int = 600) -> np.ndarray:
    safe_url = validate_media_url(url)
    if is_direct_media_url(safe_url):
        return await _ffmpeg_decode_source(safe_url, max_duration_sec=max_duration_sec)

    with tempfile.TemporaryDirectory(prefix="butea-ytdlp-") as tmpdir:
        out_tpl = os.path.join(tmpdir, "media.%(ext)s")
        cmd = [
            sys.executable,
            "-m",
            "yt_dlp",
            "--no-playlist",
            "--no-warnings",
            "--socket-timeout",
            "15",
            "--max-filesize",
            "45M",
            "--match-filter",
            f"duration <= {max_duration_sec}",
            "-f",
            "bestaudio[filesize<40M]/bestaudio/worst[height<=480]/best",
            "-o",
            out_tpl,
            safe_url,
        ]
        proc = await asyncio.create_subprocess_exec(
            *cmd,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        try:
            _stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=45.0)
        except asyncio.TimeoutError as exc:
            try:
                proc.kill()
            except ProcessLookupError:
                pass
            raise HTTPException(status_code=504, detail="Media download timed out.") from exc

        downloaded = [
            os.path.join(tmpdir, name)
            for name in os.listdir(tmpdir)
            if not name.endswith((".part", ".ytdl"))
        ]
        if proc.returncode != 0 or not downloaded:
            detail = stderr.decode("utf-8", errors="replace").strip()[:240]
            if not downloaded and proc.returncode == 0:
                detail = f"Media exceeds max duration ({max_duration_sec}s) or could not be selected."
            raise HTTPException(
                status_code=400,
                detail=f"Failed to fetch media URL: {detail or 'yt-dlp returned no file'}",
            )
        downloaded.sort(key=lambda p: os.path.getsize(p), reverse=True)
        return await _ffmpeg_decode_source(downloaded[0], max_duration_sec=max_duration_sec)


def create_app(
    backend: AsrBackend | None = None,
    vad_factory: Callable[[], StreamingUtteranceSegmenter] | None = None,
    url_fetcher: Callable[[str, int], Awaitable[np.ndarray]] | None = None,
    slice_fetcher: Callable[[str, float, float], Awaitable[tuple[np.ndarray, float | None]]] | None = None,
    ytdlp_slice_fetcher: Callable[[str, float, float], Awaitable[np.ndarray]] | None = None,
) -> FastAPI:
    state: dict[str, Any] = {"backend": backend}
    executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="asr-gpu")

    def make_segmenter() -> StreamingUtteranceSegmenter:
        if vad_factory is not None:
            return vad_factory()
        kwargs: dict[str, int] = {}
        env_map = {
            "ASR_END_SILENCE_MS": "end_silence_ms",
            "ASR_PARTIAL_INTERVAL_MS": "partial_interval_ms",
            "ASR_SOFT_MAX_MS": "soft_max_utterance_ms",
            "ASR_MAX_UTTERANCE_MS": "max_utterance_ms",
        }
        for env_key, arg_name in env_map.items():
            raw = os.getenv(env_key, "").strip()
            if raw:
                try:
                    kwargs[arg_name] = int(raw)
                except ValueError:
                    pass
        return StreamingUtteranceSegmenter(SileroVadEngine(), **kwargs)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        if state["backend"] is None:
            state["backend"] = await asyncio.get_running_loop().run_in_executor(
                executor, create_backend
            )
        try:
            yield
        finally:
            executor.shutdown(wait=False)

    fastapi_app = FastAPI(title="Butea ASR Server", lifespan=lifespan)
    fastapi_app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @fastapi_app.get("/health")
    async def health():
        active: AsrBackend | None = state["backend"]
        if active is None:
            raise HTTPException(status_code=503, detail="ASR model is not loaded yet.")
        return {
            "ok": True,
            "status": "ready",
            "url_transcribe": True,
            "url_stream_transcribe": True,
            **active.info(),
        }

    @fastapi_app.get("/v1/logs")
    async def get_logs(lines: int = 80):
        n = max(1, min(200, int(lines or 80)))
        return {"ok": True, "lines": list(_server_logs)[-n:]}

    @fastapi_app.post("/v1/audio/transcribe-url-stream")
    async def transcribe_url_stream(req: TranscribeUrlStreamRequest, request: Request):
        active: AsrBackend | None = state["backend"]
        if active is None:
            raise HTTPException(status_code=503, detail="ASR model is not loaded yet.")

        safe_url = validate_media_url(req.url)
        start_sec = max(0.0, float(req.start_sec or 0.0))
        first_chunk_sec = max(10.0, min(90.0, float(req.first_chunk_sec or 35.0)))
        chunk_sec = max(10.0, min(120.0, float(req.chunk_sec or 60.0)))
        max_total_sec = max(30, min(14400, int(req.max_total_sec or 7200)))
        initial_lang = normalize_language(req.language)
        initial_prompt = req.prompt

        def sse(payload: dict[str, Any]) -> str:
            return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"

        async def event_gen():
            detected_lang = initial_lang
            rolling_prompt = initial_prompt
            cursor = start_sec
            limit_sec = start_sec + max_total_sec
            chunk_index = 0
            resolved: ResolvedMedia | None = None
            used_cache = False
            use_output_seek = False
            use_ytdlp_slice = False
            total_duration: float | None = None
            loop = asyncio.get_running_loop()
            step_box: dict[str, Any] = {}

            async def poll_with_keepalive(awaitable: Any, interval: float = 10.0):
                step_box.clear()
                task = asyncio.ensure_future(awaitable)
                try:
                    while True:
                        if await request.is_disconnected():
                            task.cancel()
                            raise asyncio.CancelledError()
                        done, _ = await asyncio.wait({task}, timeout=interval)
                        if task in done:
                            step_box["value"] = task.result()
                            return
                        yield ": keepalive\n\n"
                finally:
                    if not task.done():
                        task.cancel()

            _log_event(
                f"[stream] start url={safe_url} start_sec={start_sec:.1f} first={first_chunk_sec:.0f} chunk={chunk_sec:.0f}"
            )

            try:
                if await request.is_disconnected():
                    return

                if slice_fetcher is None:
                    async for ping in poll_with_keepalive(resolve_media_source(safe_url)):
                        yield ping
                    resolved, used_cache = step_box["value"]
                    total_duration = resolved.duration

                while cursor < limit_sec:
                    if await request.is_disconnected():
                        return

                    window_sec = first_chunk_sec if chunk_index == 0 else chunk_sec
                    if total_duration is not None:
                        if cursor >= total_duration - 0.3:
                            break
                        window_sec = min(window_sec, max(1.0, total_duration - cursor + 0.5))

                    ytdlp_fn = ytdlp_slice_fetcher or _ytdlp_download_slice
                    eof_break = False

                    try:
                        if slice_fetcher is not None:
                            async for ping in poll_with_keepalive(
                                slice_fetcher(safe_url, cursor, window_sec)
                            ):
                                yield ping
                            audio, fetched_dur = step_box["value"]
                            if fetched_dur is not None:
                                total_duration = fetched_dur
                        elif use_ytdlp_slice:
                            async for ping in poll_with_keepalive(
                                ytdlp_fn(safe_url, cursor, window_sec)
                            ):
                                yield ping
                            audio = step_box["value"]
                        else:
                            assert resolved is not None
                            try:
                                async for ping in poll_with_keepalive(
                                    _ffmpeg_decode_slice(
                                        resolved.url,
                                        cursor,
                                        window_sec,
                                        user_agent=resolved.user_agent,
                                        headers=resolved.headers,
                                        output_seek=use_output_seek,
                                    )
                                ):
                                    yield ping
                                audio = step_box["value"]
                            except HTTPException as first_exc:
                                if (
                                    chunk_index > 0
                                    and first_exc.status_code == 400
                                    and total_duration is not None
                                    and cursor >= total_duration - 5.0
                                ):
                                    eof_break = True
                                    audio = np.zeros(0, dtype=np.float32)
                                elif not is_direct_media_url(safe_url) and first_exc.status_code == 400:
                                    recovered = False
                                    if used_cache or chunk_index > 0:
                                        try:
                                            async for ping in poll_with_keepalive(
                                                resolve_media_source(safe_url, force_refresh=True)
                                            ):
                                                yield ping
                                            resolved, used_cache = step_box["value"]
                                            total_duration = resolved.duration
                                            async for ping in poll_with_keepalive(
                                                _ffmpeg_decode_slice(
                                                    resolved.url,
                                                    cursor,
                                                    window_sec,
                                                    user_agent=resolved.user_agent,
                                                    headers=resolved.headers,
                                                    output_seek=use_output_seek,
                                                )
                                            ):
                                                yield ping
                                            audio = step_box["value"]
                                            recovered = True
                                        except HTTPException:
                                            recovered = False
                                    if not recovered:
                                        _log_event(
                                            f"[stream] ffmpeg failed ({str(first_exc.detail)[:90]}) -> fallback yt-dlp download-sections"
                                        )
                                        use_ytdlp_slice = True
                                        async for ping in poll_with_keepalive(
                                            ytdlp_fn(safe_url, cursor, window_sec)
                                        ):
                                            yield ping
                                        audio = step_box["value"]
                                else:
                                    raise

                            if (
                                not eof_break
                                and len(audio) < 4000
                                and cursor > 0.0
                                and not use_output_seek
                                and (
                                    ".m3u8" in resolved.url.lower()
                                    or (total_duration is not None and cursor < total_duration - 2.0)
                                )
                            ):
                                _log_event(
                                    f"[stream] empty input-seek at cursor={cursor:.1f} -> retry output-seek"
                                )
                                use_output_seek = True
                                async for ping in poll_with_keepalive(
                                    _ffmpeg_decode_slice(
                                        resolved.url,
                                        cursor,
                                        window_sec,
                                        user_agent=resolved.user_agent,
                                        headers=resolved.headers,
                                        output_seek=True,
                                    )
                                ):
                                    yield ping
                                audio = step_box["value"]
                                if (
                                    len(audio) < 4000
                                    and not is_direct_media_url(safe_url)
                                    and total_duration is not None
                                    and cursor < total_duration - 3.0
                                ):
                                    _log_event(
                                        f"[stream] empty output-seek at cursor={cursor:.1f} -> fallback yt-dlp slice"
                                    )
                                    use_ytdlp_slice = True
                                    async for ping in poll_with_keepalive(
                                        ytdlp_fn(safe_url, cursor, window_sec)
                                    ):
                                        yield ping
                                    audio = step_box["value"]
                    except HTTPException as exc:
                        if (
                            chunk_index > 0
                            and exc.status_code == 400
                            and total_duration is not None
                            and cursor >= total_duration - 5.0
                        ):
                            break
                        raise

                    if eof_break:
                        break

                    actual_dur = float(len(audio)) / 16000.0
                    if actual_dur < 0.25:
                        if chunk_index == 0:
                            yield sse({"type": "error", "message": "未能从该视频提取到有效音频"})
                            return
                        break

                    if await request.is_disconnected():
                        return

                    chunk_lang = detected_lang
                    chunk_prompt = rolling_prompt
                    async for ping in poll_with_keepalive(
                        loop.run_in_executor(
                            executor,
                            lambda a=audio, lg=chunk_lang, pr=chunk_prompt: active.transcribe(
                                a,
                                language=lg,
                                prompt=pr,
                                beam_size=3,
                                vad_filter=True,
                                temperature=0.0,
                                word_timestamps=True,
                            ),
                        )
                    ):
                        yield ping
                    result = step_box["value"]

                    if await request.is_disconnected():
                        return

                    if detected_lang is None:
                        detected_lang = normalize_language(result.language)

                    emitted, next_cursor, eof = advance_chunk_cursor(
                        cursor, actual_dur, window_sec, result.segments, total_duration
                    )
                    if emitted:
                        tail_text = " ".join(seg["text"] for seg in emitted[-2:]).strip()
                        rolling_prompt = tail_text[-160:] if tail_text else rolling_prompt

                    _log_event(
                        f"[stream] chunk idx={chunk_index} range={cursor:.1f}-{next_cursor:.1f} segs={len(emitted)} eof={eof}"
                    )

                    yield sse(
                        {
                            "type": "chunk",
                            "chunkIndex": chunk_index,
                            "startSec": round(cursor, 3),
                            "endSec": next_cursor,
                            "coveredUntilSec": next_cursor,
                            "totalDurationSec": total_duration,
                            "language": detected_lang or result.language,
                            "segments": emitted,
                        }
                    )

                    cursor = next_cursor
                    chunk_index += 1
                    if eof or cursor >= limit_sec:
                        break

                _log_event(f"[stream] done covered={cursor:.1f} total={total_duration}")
                yield sse(
                    {
                        "type": "done",
                        "language": detected_lang,
                        "coveredUntilSec": round(cursor, 3),
                        "totalDurationSec": total_duration,
                    }
                )
            except asyncio.CancelledError:
                _log_event(f"[stream] cancelled at cursor={cursor:.1f}")
                return
            except HTTPException as exc:
                _log_event(f"[stream] error status={exc.status_code} detail={str(exc.detail)[:120]}")
                yield sse({"type": "error", "message": str(exc.detail)})

        return StreamingResponse(
            event_gen(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    @fastapi_app.post("/v1/audio/transcribe-url")
    async def transcribe_url(req: TranscribeUrlRequest):
        active: AsrBackend | None = state["backend"]
        if active is None:
            raise HTTPException(status_code=503, detail="ASR model is not loaded yet.")

        safe_url = validate_media_url(req.url)
        max_dur = max(10, min(900, int(req.max_duration_sec or 600)))
        fetcher = url_fetcher or decode_media_url_to_f32
        audio = await fetcher(safe_url, max_dur)
        norm_lang = normalize_language(req.language)

        loop = asyncio.get_running_loop()
        result = await loop.run_in_executor(
            executor,
            lambda: active.transcribe(
                audio,
                language=norm_lang,
                prompt=req.prompt,
                beam_size=3,
                vad_filter=True,
                temperature=0.0,
                word_timestamps=True,
            ),
        )
        return {
            "task": "transcribe",
            "language": result.language,
            "duration": round(result.duration, 2),
            "text": result.text,
            "segments": result.segments,
        }

    @fastapi_app.post("/v1/audio/transcriptions")
    async def transcriptions(
        file: UploadFile = File(...),
        model: str | None = Form(None),
        language: str | None = Form(None),
        prompt: str | None = Form(None),
        response_format: str = Form("json"),
        temperature: float = Form(0.0),
    ):
        del model
        active: AsrBackend | None = state["backend"]
        if active is None:
            raise HTTPException(status_code=503, detail="ASR model is not loaded yet.")

        raw = await file.read()
        suffix = os.path.splitext(file.filename or "")[1]
        audio = await decode_audio_to_f32(raw, suffix=suffix)
        norm_lang = normalize_language(language)

        loop = asyncio.get_running_loop()
        result = await loop.run_in_executor(
            executor,
            lambda: active.transcribe(
                audio,
                language=norm_lang,
                prompt=prompt,
                beam_size=5,
                vad_filter=True,
                temperature=temperature,
            ),
        )

        fmt = (response_format or "json").strip().lower()
        if fmt == "text":
            return PlainTextResponse(result.text)
        if fmt == "srt":
            return PlainTextResponse(_format_srt(result.segments))
        if fmt == "vtt":
            return PlainTextResponse(_format_vtt(result.segments))
        if fmt == "verbose_json":
            return {
                "task": "transcribe",
                "language": result.language,
                "duration": round(result.duration, 2),
                "text": result.text,
                "segments": result.segments,
            }
        return {"text": result.text}

    @fastapi_app.websocket("/ws")
    async def ws_stream(websocket: WebSocket):
        await websocket.accept()
        active: AsrBackend | None = state["backend"]
        if active is None:
            await websocket.send_json({"type": "error", "message": "ASR model is not ready."})
            await websocket.close(code=1013)
            return

        language: str | None = None
        segmenter = make_segmenter()
        last_partial = ""
        partial_in_flight = False
        pending_tasks: set[asyncio.Task[None]] = set()
        send_lock = asyncio.Lock()
        closed = False
        loop = asyncio.get_running_loop()

        async def send_json(payload: dict[str, Any]) -> None:
            nonlocal closed
            if closed:
                return
            async with send_lock:
                if not closed:
                    try:
                        await websocket.send_json(payload)
                    except (WebSocketDisconnect, RuntimeError):
                        closed = True

        async def run_partial(audio_chunk: np.ndarray) -> None:
            nonlocal partial_in_flight, last_partial
            try:
                dur = float(len(audio_chunk)) / 16000.0
                res = await loop.run_in_executor(
                    executor,
                    lambda: active.transcribe(
                        audio_chunk,
                        language=language,
                        prompt=None,
                        beam_size=1,
                        vad_filter=False,
                        temperature=0.0,
                    ),
                )
                text = res.text.strip()
                if text and text != last_partial and not is_likely_hallucination(text, dur):
                    last_partial = text
                    await send_json({"type": "partial", "text": text})
            except Exception as exc:
                await send_json({"type": "error", "message": str(exc)})
            finally:
                partial_in_flight = False

        async def run_final(audio_chunk: np.ndarray) -> None:
            nonlocal last_partial
            try:
                dur = float(len(audio_chunk)) / 16000.0
                res = await loop.run_in_executor(
                    executor,
                    lambda: active.transcribe(
                        audio_chunk,
                        language=language,
                        prompt=None,
                        beam_size=2,
                        vad_filter=False,
                        temperature=0.0,
                    ),
                )
                last_partial = ""
                text = res.text.strip()
                if text and not is_likely_hallucination(text, dur):
                    await send_json({"type": "final", "text": text})
            except Exception as exc:
                await send_json({"type": "error", "message": str(exc)})

        try:
            while True:
                msg = await websocket.receive()
                if msg.get("type") == "websocket.disconnect":
                    break

                if msg.get("text") is not None:
                    try:
                        data = json.loads(msg["text"])
                    except json.JSONDecodeError:
                        continue
                    msg_type = data.get("type")
                    if msg_type == "start":
                        sr = int(data.get("sampleRate", 16000))
                        enc = str(data.get("encoding", "pcm_s16le")).lower()
                        if sr != 16000 or enc != "pcm_s16le":
                            await send_json(
                                {
                                    "type": "error",
                                    "message": f"Unsupported stream format: {sr}Hz {enc} (expected 16000Hz pcm_s16le)",
                                }
                            )
                            await websocket.close(code=1003)
                            break
                        language = normalize_language(data.get("language"))
                        segmenter.reset()
                        last_partial = ""
                    elif msg_type == "stop":
                        tail = segmenter.flush()
                        if tail is not None:
                            await run_final(tail)
                        closed = True
                        await websocket.close()
                        break
                    continue

                raw_bytes = msg.get("bytes")
                if not raw_bytes:
                    continue
                for event_type, audio_chunk in segmenter.feed_pcm16(raw_bytes):
                    if event_type == "partial":
                        if not partial_in_flight:
                            partial_in_flight = True
                            task = asyncio.create_task(run_partial(audio_chunk))
                            pending_tasks.add(task)
                            task.add_done_callback(pending_tasks.discard)
                    elif event_type == "final":
                        await run_final(audio_chunk)
        except WebSocketDisconnect:
            pass
        finally:
            closed = True
            for task in list(pending_tasks):
                task.cancel()

    return fastapi_app


app = create_app()
