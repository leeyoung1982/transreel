# Self-Hosted Streaming ASR WebSocket Protocol

TransReel's **Self-Hosted ASR (WebSocket)** mode (default `ws://127.0.0.1:8082/ws`) uses a minimal WebSocket protocol so you can run a zero-cost transcription server on your own machine or LAN host (`faster-whisper`, `SenseVoice`, `FunASR`, `Qwen3-ASR`, `MLX`, etc.).

## 1. Connection & Handshake

Right after opening the WebSocket, TransReel sends a text frame:

```json
{
  "type": "start",
  "sampleRate": 16000,
  "channels": 1,
  "encoding": "pcm_s16le",
  "language": "auto"
}
```

When stopping capture, the extension sends a stop frame before closing:

```json
{ "type": "stop" }
```

## 2. Audio Frames (Client -> Server)

- Binary frame (`ArrayBuffer`)
- Format: 16kHz, mono, little-endian signed 16-bit PCM (`pcm_s16le`)
- Chunk size: ~`128ms` per frame (2048 samples = 4096 bytes)

## 3. Transcript Frames (Server -> Client)

Interim preview (displayed without triggering translation):

```json
{ "type": "partial", "text": "When you build a real" }
```

Final utterance (appended to transcript and sent to the configured translation provider):

```json
{ "type": "final", "text": "When you build a real product, users notice." }
```

Error:

```json
{ "type": "error", "message": "GPU out of memory" }
```

## 4. Network & Security Notes

- When using plain `ws://`, bind only to `127.0.0.1` or a private VPN interface (such as `<your-host>:8082`); do not expose unauthenticated `ws://` on the public internet.
- If running behind a reverse proxy, ensure WebSocket upgrades (`Upgrade: websocket`) are enabled.

## 5. HTTP Endpoints Reused on the Same Server

The reference server in `server/` also exposes:

- `GET /health`: returns readiness, backend, device, and model metadata:
  ```json
  { "ok": true, "status": "ready", "backend": "faster-whisper", "device": "cuda", "compute_type": "float16", "model": "large-v3-turbo", "gpu": "GPU" }
  ```
- `POST /v1/audio/transcriptions`: OpenAI-compatible `multipart/form-data` transcription endpoint (`file`, `language`, `prompt`, `response_format`: `json` / `text` / `verbose_json` / `srt` / `vtt`).
- `GET /v1/logs?lines=80`: optional tail endpoint for the diagnostic viewer in TransReel Settings.
