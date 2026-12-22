# TransReel

**BYOK AI Bilingual Subtitles** Chrome Extension (MV3) for **YouTube**, **Netflix**, **X**, and **web podcasts / live audio**. Built with **WXT + TypeScript + React**.

## Highlights

- **6 UI Languages (Auto + Manual Switch)**: English (`en`, default fallback), 简体中文 (`zh-CN`), 繁體中文 (`zh-TW`), 日本語 (`ja`), 한국어 (`ko`), ภาษาไทย (`th`), plus Chrome Web Store `_locales`.
- **14 Target Subtitle Languages**: English, Simplified Chinese, Traditional Chinese, Japanese, Korean, Thai, Spanish, French, German, Portuguese, Italian, Russian, Vietnamese, and Indonesian.
- **Locale-Aware Defaults & Currency**: Fresh installs auto-match the browser's target language; `zh-CN` displays `¥` and defaults to `Qwen-MT`, while international locales display `$` and default to `OpenAI`.
- **YouTube, Netflix & X Bilingual Subtitles**:
  - **YouTube** (Watch, Shorts, Live): Passive `/api/timedtext` interception, automatic ASR cue merging, native dual-track alignment at zero cost, fullscreen re-anchoring.
  - **Netflix**: Captures `timedtexttracks` (TTML / WebVTT), signed CDN requests with `credentials: 'omit'`, Simplified/Traditional Chinese fallback, Cadmium player seek/pause integration.
  - **X**: Soft-caption detection with automatic quote-card resolution and optional segmented speech-to-text fallback.
- **Web Podcasts & Uncaptioned Audio**:
  - Cloud streaming/batch ASR (**Deepgram Nova-3**, **AssemblyAI**, **Soniox Realtime**) — zero server required.
  - Optional **Self-Hosted ASR** (`ws://127.0.0.1:8082/ws` compatible; see [docs/local-asr-protocol.md](docs/local-asr-protocol.md)).
  - Unified **Side Panel** transcript with click-to-seek, search, contextual word lookup, and Markdown / bilingual SRT export.
- **BYOK Translation Engine**: Qwen-MT (auto-probing 3 endpoints), DeepSeek, OpenAI, Gemini, Claude, Local Ollama, and self-hosted OpenAI-compatible endpoints (`http://127.0.0.1:8081/v1` default). Includes IndexedDB caching, 60s local-model breaker, and automatic fallback routing.

## Local Development

```bash
pnpm install
pnpm typecheck
pnpm build
pnpm test
```

Load `dist/chrome-mv3/` in `chrome://extensions` with **Developer mode** enabled.

## Optional Self-Hosted Server

Template scripts live under `server/` (`start.sh`, `butea-asr.service`). Configure `ASR_HOST` and `ASR_PORT` via environment variables (defaults to `127.0.0.1:8082`).

## Privacy & License

- Privacy Policy: [PRIVACY.md](PRIVACY.md)
- License: [MIT](LICENSE) — Crafted by Butea Studio
- Support: support@butea.io

---

## 简介（中文）

TransReel 是一款 BYOK（自带 API Key）AI 音视频双语字幕 Chrome 扩展（MV3），支持 YouTube、Netflix、X 视频以及网页播客 / 实时语音转写翻译。内置 6 门界面语言（English / 简体中文 / 繁體中文 / 日本語 / 한국어 / ภาษาไทย）与 14 门翻译目标语言，兼容导入 `transleaf-settings.json`，并支持可选的自建 OpenAI 兼容翻译与 WebSocket ASR 服务。
