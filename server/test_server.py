from __future__ import annotations

import io
import json
import wave
from typing import Any

import numpy as np
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app import (
    advance_chunk_cursor,
    create_app,
    is_direct_media_url,
    validate_media_url,
)
from backends import TranscriptResult, is_likely_hallucination, normalize_language
from vad import EnergyVadEngine, StreamingUtteranceSegmenter


class FakeBackend:
    def __init__(self) -> None:
        self.calls: list[dict[str, Any]] = []

    def info(self) -> dict[str, Any]:
        return {
            "backend": "fake",
            "device": "cuda",
            "compute_type": "float16",
            "model": "large-v3-turbo",
            "gpu": "NVIDIA GB10",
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
        self.calls.append(
            {
                "len": int(len(audio)),
                "language": language,
                "prompt": prompt,
                "beam_size": beam_size,
                "vad_filter": vad_filter,
                "temperature": temperature,
                "word_timestamps": word_timestamps,
            }
        )
        dur = float(len(audio)) / 16000.0
        text = f"hello {prompt}" if prompt else "hello world"
        return TranscriptResult(
            text=text,
            language=language or "en",
            duration=dur,
            segments=[{"id": 0, "start": 0.0, "end": round(dur, 3), "text": text}],
        )


def _make_wav_bytes(duration_sec: float = 0.6, sr: int = 16000) -> bytes:
    t = np.linspace(0, duration_sec, int(sr * duration_sec), endpoint=False)
    pcm = (np.sin(2 * np.pi * 440 * t) * 16000).astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())
    return buf.getvalue()


def _make_pcm16_tone(duration_ms: int, amp: int = 12000, sr: int = 16000) -> bytes:
    n = int(sr * duration_ms / 1000)
    if amp == 0:
        return np.zeros(n, dtype="<i2").tobytes()
    t = np.linspace(0, duration_ms / 1000.0, n, endpoint=False)
    return (np.sin(2 * np.pi * 300 * t) * amp).astype("<i2").tobytes()


def test_helpers():
    assert normalize_language(None) is None
    assert normalize_language("auto") is None
    assert normalize_language("multi") is None
    assert normalize_language("zh-CN") == "zh"
    assert normalize_language("en_US") == "en"
    assert is_likely_hallucination("", 2.0) is True
    assert is_likely_hallucination("Thank you.", 0.5) is True
    assert is_likely_hallucination("Thank you.", 2.0) is False
    assert is_likely_hallucination("Real sentence.", 0.6) is False


def test_health_and_transcriptions():
    backend = FakeBackend()
    app = create_app(
        backend=backend,
        vad_factory=lambda: StreamingUtteranceSegmenter(EnergyVadEngine()),
    )
    client = TestClient(app)

    h = client.get("/health")
    assert h.status_code == 200
    assert h.json()["ok"] is True
    assert h.json()["gpu"] == "NVIDIA GB10"

    wav = _make_wav_bytes()

    r_json = client.post(
        "/v1/audio/transcriptions",
        files={"file": ("test.wav", wav, "audio/wav")},
        data={"language": "auto", "prompt": "Butea Sub"},
    )
    assert r_json.status_code == 200
    assert r_json.json() == {"text": "hello Butea Sub"}
    assert backend.calls[-1]["language"] is None
    assert backend.calls[-1]["prompt"] == "Butea Sub"

    r_text = client.post(
        "/v1/audio/transcriptions",
        files={"file": ("test.wav", wav, "audio/wav")},
        data={"response_format": "text", "language": "zh-CN"},
    )
    assert r_text.status_code == 200
    assert r_text.text == "hello world"
    assert backend.calls[-1]["language"] == "zh"

    r_verbose = client.post(
        "/v1/audio/transcriptions",
        files={"file": ("test.wav", wav, "audio/wav")},
        data={"response_format": "verbose_json"},
    )
    assert r_verbose.status_code == 200
    body = r_verbose.json()
    assert body["task"] == "transcribe"
    assert body["text"] == "hello world"
    assert len(body["segments"]) == 1


def test_ws_stream_final_and_stop_flush():
    backend = FakeBackend()
    app = create_app(
        backend=backend,
        vad_factory=lambda: StreamingUtteranceSegmenter(EnergyVadEngine()),
    )
    client = TestClient(app)

    with client.websocket_connect("/ws") as ws:
        ws.send_text(
            json.dumps(
                {
                    "type": "start",
                    "sampleRate": 16000,
                    "channels": 1,
                    "encoding": "pcm_s16le",
                    "language": "auto",
                }
            )
        )
        # Send 640ms speech followed by 700ms silence -> emits partial then final
        ws.send_bytes(_make_pcm16_tone(640, amp=12000))
        ws.send_bytes(_make_pcm16_tone(700, amp=0))
        seen = [ws.receive_json()]
        if seen[-1]["type"] == "partial":
            seen.append(ws.receive_json())
        assert seen[-1]["type"] == "final"
        assert seen[-1]["text"] == "hello world"

        # Send 500ms speech and stop without trailing silence -> flush emits final
        ws.send_bytes(_make_pcm16_tone(500, amp=12000))
        ws.send_text(json.dumps({"type": "stop"}))
        ev2 = ws.receive_json()
        while ev2["type"] == "partial":
            ev2 = ws.receive_json()
        assert ev2["type"] == "final"
        assert ev2["text"] == "hello world"


def test_soft_max_splits_on_brief_pause():
    seg = StreamingUtteranceSegmenter(EnergyVadEngine())
    events = seg.feed_pcm16(_make_pcm16_tone(5800, amp=12000))
    events.extend(seg.feed_pcm16(_make_pcm16_tone(200, amp=0)))
    finals = [e for e in events if e[0] == "final"]
    partials = [e for e in events if e[0] == "partial"]
    assert len(partials) >= 3
    assert len(finals) == 1


def test_validate_media_url_and_transcribe_url():
    assert validate_media_url("https://www.youtube.com/shorts/abc123def") == "https://www.youtube.com/shorts/abc123def"
    assert validate_media_url("https://x.com/user/status/123456") == "https://x.com/user/status/123456"
    assert validate_media_url("https://video.twimg.com/ext_tw_video/1/pu/vid/320x568/a.mp4").endswith(".mp4")
    assert is_direct_media_url("https://video.twimg.com/ext_tw_video/1/pu/vid/320x568/a.mp4") is True
    assert is_direct_media_url("https://www.youtube.com/shorts/abc123def") is False

    for bad in (
        "http://127.0.0.1:8080/x",
        "http://10.0.0.5:8081/v1/models",
        "file:///etc/passwd",
        "https://evil.example.com/a.mp4",
    ):
        with pytest.raises(HTTPException):
            validate_media_url(bad)

    async def fake_fetcher(url: str, max_dur: int) -> np.ndarray:
        assert "youtube.com/shorts/" in url
        assert max_dur == 180
        return np.zeros(16000, dtype=np.float32)

    backend = FakeBackend()
    app = create_app(
        backend=backend,
        vad_factory=lambda: StreamingUtteranceSegmenter(EnergyVadEngine()),
        url_fetcher=fake_fetcher,
    )
    client = TestClient(app)

    h = client.get("/health")
    assert h.status_code == 200
    assert h.json()["url_transcribe"] is True

    r = client.post(
        "/v1/audio/transcribe-url",
        json={
            "url": "https://www.youtube.com/shorts/abc123def",
            "language": "auto",
            "max_duration_sec": 180,
        },
    )
    assert r.status_code == 200
    body = r.json()
    assert body["task"] == "transcribe"
    assert body["text"] == "hello world"
    assert len(body["segments"]) == 1
    assert backend.calls[-1]["language"] is None


def test_advance_chunk_cursor_boundaries():
    # Drops truncated final sentence near chunk boundary and rewinds cursor to previous end
    segs = [
        {"id": 0, "start": 0.0, "end": 18.0, "text": "First complete sentence."},
        {"id": 1, "start": 19.0, "end": 34.7, "text": "Cut off mid"},
    ]
    emitted, next_cur, eof = advance_chunk_cursor(10.0, 35.0, 35.0, segs, total_duration=120.0)
    assert eof is False
    assert len(emitted) == 1
    assert emitted[0]["start"] == 10.0
    assert emitted[0]["end"] == 28.0
    assert next_cur == 28.0

    # Keeps natural pause segment when trailing silence >= 0.8s
    segs_pause = [
        {"id": 0, "start": 0.0, "end": 12.0, "text": "Hello."},
        {"id": 1, "start": 13.0, "end": 33.5, "text": "Done cleanly."},
    ]
    emitted2, next_cur2, eof2 = advance_chunk_cursor(0.0, 35.0, 35.0, segs_pause, total_duration=120.0)
    assert eof2 is False
    assert len(emitted2) == 2
    assert next_cur2 == 33.5

    # Silence/music guarantees forward progress
    emitted3, next_cur3, eof3 = advance_chunk_cursor(0.0, 35.0, 35.0, [], total_duration=120.0)
    assert eof3 is False
    assert emitted3 == []
    assert next_cur3 == 33.5

    # Short actual duration signals EOF and keeps all segments
    emitted4, next_cur4, eof4 = advance_chunk_cursor(30.0, 4.0, 10.0, [{"id": 0, "start": 0.0, "end": 3.8, "text": "End."}], None)
    assert eof4 is True
    assert len(emitted4) == 1
    assert emitted4[0]["start"] == 30.0
    assert next_cur4 == 34.0


def test_transcribe_url_stream_sse():
    seen_slices: list[tuple[float, float]] = []

    async def fake_slice_fetcher(url: str, start_sec: float, dur_sec: float) -> tuple[np.ndarray, float | None]:
        assert "youtube.com/watch" in url
        seen_slices.append((start_sec, dur_sec))
        if start_sec < 5.0:
            return np.zeros(16000 * 10, dtype=np.float32), 14.0
        return np.zeros(16000 * 4, dtype=np.float32), 14.0

    backend = FakeBackend()
    app = create_app(
        backend=backend,
        vad_factory=lambda: StreamingUtteranceSegmenter(EnergyVadEngine()),
        slice_fetcher=fake_slice_fetcher,
    )
    client = TestClient(app)

    h = client.get("/health")
    assert h.status_code == 200
    assert h.json()["url_stream_transcribe"] is True

    with client.stream(
        "POST",
        "/v1/audio/transcribe-url-stream",
        json={
            "url": "https://www.youtube.com/watch?v=jNQXAC9IVRw",
            "language": "auto",
            "first_chunk_sec": 10.0,
            "chunk_sec": 10.0,
        },
    ) as resp:
        assert resp.status_code == 200
        events = [
            json.loads(line[len("data: "):])
            for line in resp.iter_lines()
            if line.startswith("data: ")
        ]

    assert [e["type"] for e in events] == ["chunk", "chunk", "done"]
    assert events[0]["chunkIndex"] == 0
    assert events[0]["startSec"] == 0.0
    assert events[0]["endSec"] == 10.0
    assert events[0]["segments"][0]["text"] == "hello world"
    assert events[1]["chunkIndex"] == 1
    assert events[1]["startSec"] == 10.0
    assert events[1]["endSec"] == 14.0
    assert events[1]["segments"][0]["start"] == 10.0
    assert events[1]["segments"][0]["text"] == "hello hello world"
    assert events[2]["coveredUntilSec"] == 14.0
    assert len(seen_slices) == 2


def test_transcribe_url_stream_emits_error_on_mid_stream_400():
    async def failing_mid_stream(url: str, start_sec: float, dur_sec: float) -> tuple[np.ndarray, float | None]:
        del url, dur_sec
        if start_sec < 5.0:
            return np.zeros(16000 * 10, dtype=np.float32), 180.0
        raise HTTPException(status_code=400, detail="CDN reset mid-stream")

    backend = FakeBackend()
    app = create_app(
        backend=backend,
        vad_factory=lambda: StreamingUtteranceSegmenter(EnergyVadEngine()),
        slice_fetcher=failing_mid_stream,
    )
    client = TestClient(app)

    with client.stream(
        "POST",
        "/v1/audio/transcribe-url-stream",
        json={
            "url": "https://video.twimg.com/ext_tw_video/1/pu/vid/320x180/a.mp4",
            "language": "auto",
            "first_chunk_sec": 10.0,
            "chunk_sec": 10.0,
        },
    ) as resp:
        assert resp.status_code == 200
        events = [
            json.loads(line[len("data: "):])
            for line in resp.iter_lines()
            if line.startswith("data: ")
        ]

    assert [e["type"] for e in events] == ["chunk", "error"]
    assert "CDN reset" in events[1]["message"]


def test_logs_endpoint_sanitizes_query_strings():
    import app as app_mod

    app_mod._server_logs.clear()
    app_mod._log_event("[probe] url=https://rr1.googlevideo.com/videoplayback?sig=secret123&pot=abc ok")
    client = TestClient(create_app(backend=FakeBackend()))
    res = client.get("/v1/logs?lines=10")
    assert res.status_code == 200
    body = res.json()
    assert body["ok"] is True
    assert len(body["lines"]) == 1
    assert "secret123" not in body["lines"][0]
    assert "pot=abc" not in body["lines"][0]
    assert "https://rr1.googlevideo.com/videoplayback?..." in body["lines"][0]


def test_transcribe_url_stream_retries_output_seek_on_empty_m3u8_input_seek(monkeypatch):
    import app as app_mod

    calls: list[tuple[float, bool]] = []

    async def fake_resolve(url: str, force_refresh: bool = False):
        del url, force_refresh
        return (
            app_mod.ResolvedMedia(
                url="https://video.twimg.com/amplify_video/1/pl/mp4a/128000/audio.m3u8",
                duration=70.0,
            ),
            False,
        )

    async def fake_ffmpeg(
        source: str,
        start_sec: float,
        duration_sec: float,
        user_agent: str | None = None,
        headers: dict[str, str] | None = None,
        output_seek: bool = False,
        timeout: float = 35.0,
    ) -> np.ndarray:
        del source, user_agent, headers, timeout
        calls.append((start_sec, output_seek))
        if start_sec == 0.0:
            return np.zeros(16000 * 35, dtype=np.float32)
        if not output_seek:
            return np.zeros(0, dtype=np.float32)
        return np.zeros(int(16000 * min(duration_sec, 35.0)), dtype=np.float32)

    monkeypatch.setattr(app_mod, "resolve_media_source", fake_resolve)
    monkeypatch.setattr(app_mod, "_ffmpeg_decode_slice", fake_ffmpeg)

    client = TestClient(create_app(backend=FakeBackend()))
    with client.stream(
        "POST",
        "/v1/audio/transcribe-url-stream",
        json={
            "url": "https://x.com/i/status/2128272228483568008",
            "first_chunk_sec": 35.0,
            "chunk_sec": 60.0,
        },
    ) as resp:
        assert resp.status_code == 200
        events = [
            json.loads(line[len("data: "):])
            for line in resp.iter_lines()
            if line.startswith("data: ")
        ]

    assert [e["type"] for e in events] == ["chunk", "chunk", "done"]
    assert events[-1]["coveredUntilSec"] >= 69.5
    assert calls[0] == (0.0, False)
    assert (35.0, False) in calls
    assert (35.0, True) in calls


def test_transcribe_url_stream_falls_back_to_ytdlp_slice_on_chunk0_403(monkeypatch):
    import app as app_mod

    ytdlp_calls: list[tuple[float, float]] = []

    async def fake_resolve(url: str, force_refresh: bool = False):
        del url, force_refresh
        return (
            app_mod.ResolvedMedia(
                url="https://rr1.googlevideo.com/videoplayback?sig=x",
                duration=25.0,
            ),
            False,
        )

    async def fake_ffmpeg_403(*args, **kwargs):
        del args, kwargs
        raise HTTPException(
            status_code=400,
            detail="Failed to decode audio slice: Server returned 403 Forbidden (access denied)",
        )

    async def fake_ytdlp_slice(url: str, start_sec: float, dur_sec: float) -> np.ndarray:
        assert "youtube.com/shorts/" in url
        ytdlp_calls.append((start_sec, dur_sec))
        return np.zeros(int(16000 * min(dur_sec, 25.0)), dtype=np.float32)

    monkeypatch.setattr(app_mod, "resolve_media_source", fake_resolve)
    monkeypatch.setattr(app_mod, "_ffmpeg_decode_slice", fake_ffmpeg_403)

    client = TestClient(
        create_app(backend=FakeBackend(), ytdlp_slice_fetcher=fake_ytdlp_slice)
    )
    with client.stream(
        "POST",
        "/v1/audio/transcribe-url-stream",
        json={
            "url": "https://www.youtube.com/shorts/BSzqx78hIB0",
            "first_chunk_sec": 35.0,
            "chunk_sec": 60.0,
        },
    ) as resp:
        assert resp.status_code == 200
        events = [
            json.loads(line[len("data: "):])
            for line in resp.iter_lines()
            if line.startswith("data: ")
        ]

    assert [e["type"] for e in events] == ["chunk", "done"]
    assert events[-1]["coveredUntilSec"] >= 24.5
    assert len(ytdlp_calls) == 1


def test_word_and_text_subtitle_splitters():
    from backends import split_text_into_segments, split_words_into_segments

    monologue = (
        "Question, you know, I think whenever I'm on set in different sets, "
        "I think the most that I learn is from the crew and how different departments "
        "need different things and just being able to use that and making sure that "
        "everybody has what they need and their tools that they need to be able to "
        "move forward. So I think with Euphoria especially, just making sure that "
        "everybody can give their 100%. I'm really excited. I can't wait. "
        "I don't really have anything."
    )
    tokens = monologue.split()
    assert len(tokens) >= 80
    step = 25.6 / len(tokens)
    words = [
        (i * step, (i + 1) * step - 0.02, ("" if i == 0 else " ") + tok)
        for i, tok in enumerate(tokens)
    ]
    segs = split_words_into_segments(words, 0.0, 25.6)
    assert len(segs) >= 5
    for idx, s in enumerate(segs):
        assert s["end"] - s["start"] <= 5.5
        assert len(s["text"]) <= 95
        if idx > 0:
            assert s["start"] >= segs[idx - 1]["end"] - 0.05

    en_fallback = split_text_into_segments(0.0, 25.6, monologue)
    assert len(en_fallback) >= 5
    for idx, s in enumerate(en_fallback):
        assert s["end"] > s["start"]
        if idx > 0:
            assert s["start"] >= en_fallback[idx - 1]["end"] - 0.001

    zh_para = (
        "今天我们来聊一个非常重要的话题，就是为什么很多团队在推进人工智能项目的时候总是卡在原型阶段。"
        "其实核心问题往往不是模型能力不够，而是没有把真实业务里的数据边界和异常处理跑通。"
        "当你把每一个边缘场景都变成可观测的日志之后，整个系统的稳定性会立刻上一个台阶。"
    )
    zh_segs = split_text_into_segments(0.0, 18.0, zh_para)
    assert len(zh_segs) >= 3
    for idx, s in enumerate(zh_segs):
        assert s["end"] > s["start"]
        if idx > 0:
            assert s["start"] >= zh_segs[idx - 1]["end"] - 0.001


