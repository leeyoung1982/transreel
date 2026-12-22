# AGENTS.md — TransReel

## Architecture Boundaries

- `src/types/`: Pure TypeScript contracts (`subtitle.ts`, `asr.ts`, `settings.ts`, `messages.ts`). Zero DOM or Chrome API dependencies.
- `src/core/translator/`: Ported TransLeaf translation engine (providers, pricing, IndexedDB cache, `storage.session` 60s breaker, prompts, router, usage). Decoupled from `chrome.runtime.Port` so Vitest can test routing directly.
- `src/core/parsers/`: Pure subtitle parsers (`youtube-json3.ts`, `netflix-ttml.ts`, `netflix-manifest.ts`) using `fast-xml-parser` plus `cue-merger.ts`.
- `src/core/engine/`: `LookaheadScheduler` (`[timeMs - 5s, timeMs + 60s]`, urgent 4-cue first batch, seek cancellation) and `SubtitleSessionController`.
- `src/core/asr/`: Pure live-speech helpers (`audio.ts` downsample/Int16/RMS, `protocols.ts` WebSocket URL/message adapters & cost estimation, `export.ts` Markdown/SRT exporters).
- `src/adapters/`: Platform adapters implementing `MediaAdapter` (`youtube.ts`, `netflix.ts`) and port transport (`transport.ts`).
- `src/entrypoints/`:
  - `youtube-main.content.ts` & `netflix-main.content.ts`: `world: 'MAIN'`, `runAt: 'document_start'`. Never call `chrome.*` APIs here.
  - `youtube.content.ts` & `netflix.content.ts`: Isolated world scripts mounting `PlayerApp` in Shadow DOM.
  - `offscreen/`: Hidden document running `tabCapture` `getUserMedia`, `AudioWorklet` (`public/pcm-worklet.js`), and streaming ASR WebSocket. Only uses `chrome.runtime` + Web APIs.
  - `sidepanel/`: Chrome Side Panel live bilingual podcast transcript UI.
  - `background.ts`: MV3 service worker (state locked in `chrome.storage.session`, no persistent global state).
  - `popup/` & `options/`: React UI reusing `src/ui/theme.css`.

## Commands

- `pnpm typecheck` — `tsc --noEmit`
- `pnpm build` — `wxt build` -> `dist/chrome-mv3/`
- `pnpm test` — `vitest run` (unit tests + build manifest/icon/UTF-8 verification)

## Rules

- Do not hardcode API keys or secrets.
- Keep `world: 'MAIN'` scripts minimal and defensive so host player `fetch`/`XHR`/`JSON.parse`/`JSON.stringify` never break.
- Run `pnpm typecheck && pnpm build && pnpm test` before finishing changes.
