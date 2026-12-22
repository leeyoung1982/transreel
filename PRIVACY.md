# Privacy Policy for TransReel

> Last updated: 2026-12-22
> Publisher: Butea Studio

TransReel is a bring-your-own-key (BYOK) Chrome extension that displays synchronized bilingual subtitles, interactive word lookups, and speech-to-text transcripts for online videos and web podcasts. Butea Studio operates no backend servers for TransReel, requires no user account, runs no analytics or ads, and receives none of your data.

## What TransReel Handles

| Data | Where It Goes | Purpose |
|------|---------------|---------|
| Official dual-language caption tracks (YouTube / Netflix) | Processed locally in your browser; not sent to any AI or developer server | Align and display official bilingual subtitles at zero cost |
| Subtitle text lines and clicked words (with surrounding sentence and media title) | Sent directly from your browser to the translation provider you selected and configured (or to your own local/self-hosted server) | Perform user-initiated AI translation and contextual word lookup |
| Active tab audio or page media stream/audio file | Sent directly from your browser to the speech-to-text (ASR) provider you selected (or to your own local/self-hosted ASR server) | Generate subtitles for uncaptioned videos, livestreams, and web podcasts when you click Start |
| Your API keys (if you enter any) | Stored locally in `chrome.storage.local`; sent only in authentication headers to the provider they belong to | Authenticate your requests to the provider you chose |
| Settings and usage estimates (languages, subtitle styling, provider URLs, 30-day local estimates) | Stored locally in `chrome.storage.local` | Remember your preferences and show local cost estimates |
| Subtitle and word lookup cache | Stored locally in `IndexedDB` (up to 7 days) | Avoid re-translating or double-billing repeated lines |
| Active session transcript and redacted diagnostic logs | Stored in `chrome.storage.session`; cleared automatically when the browser closes | Support the live Side Panel and local troubleshooting (API keys, tokens, and signed URL parameters are automatically redacted) |

TransReel does **not** use `chrome.storage.sync`. Your settings and API keys are never synced to Google servers by this extension.

## Third-Party Providers

When you configure a cloud provider with your own API key, requests are sent directly from your browser to that provider under its own terms and privacy policy:

- **OpenAI:** https://openai.com/policies/privacy-policy
- **Google (Gemini):** https://policies.google.com/privacy
- **Anthropic (Claude):** https://www.anthropic.com/legal/privacy
- **DeepSeek:** https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html
- **Alibaba Cloud (Qwen):** https://www.alibabacloud.com/help/en/legal/latest/alibaba-cloud-international-website-privacy-policy
- **Deepgram:** https://deepgram.com/privacy
- **AssemblyAI:** https://www.assemblyai.com/legal/privacy-policy
- **Soniox:** https://soniox.com/privacy-policy

If you connect a local or self-hosted endpoint (such as Ollama, a self-hosted translation server, or a self-hosted WebSocket ASR server), data goes solely to the address you entered.

## What TransReel Does Not Do & Limited Use Compliance

- No analytics, tracking, advertising, profiling, or telemetry.
- No account and no data sent to Butea Studio.
- No sale of user data, no transfer to unrelated third parties, and no use for creditworthiness or lending purposes.
- No remotely hosted executable code: all extension scripts are bundled inside the package.

## Permissions

- **`activeTab` and `tabCapture`:** Capture audio from the active tab strictly when you click to start AI speech-to-text subtitles.
- **`offscreen`:** Process captured audio locally in the background for live transcription.
- **`sidePanel`:** Display the live podcast and synchronized video transcript alongside the page.
- **`tabs` and `scripting`:** Read the current tab title/URL for transcript labeling, guard against restricted browser pages, and locate/sync playback time on web podcast pages.
- **`storage`:** Save settings, API keys, cache, and usage estimates locally on your device.
- **Scoped site permissions (`host_permissions`):** Pre-granted only for YouTube, Netflix, X/Twitter (and their caption/media CDNs), the built-in AI/ASR provider APIs listed above, and `localhost` / `127.0.0.1` for local models. TransReel does **not** request `<all_urls>` at install time.
- **Optional single-origin permissions (`optional_host_permissions`):** Requested on demand only when you explicitly click to test a custom self-hosted endpoint or preload audio on a third-party web podcast site.

## Your Controls

- **Clear Subtitle Cache:** Settings → Advanced → Backup & Reset → Clear Subtitle Cache.
- **Clear Saved Keys:** Settings → Advanced → Backup & Reset → Clear Saved Keys.
- **Export / Import Settings:** Exported JSON files contain your API keys — keep them private.
- **Clear Diagnostic Logs:** Settings → Diagnostic Logs → Clear Logs.
- **Uninstall:** Removing TransReel deletes all locally stored extension data.

## Trademarks & Non-Affiliation

TransReel is an independent tool by Butea Studio. YouTube, Netflix, X, Spotify, and Apple Podcasts are trademarks of their respective owners. TransReel is not affiliated with, endorsed by, or sponsored by any of those services.

## Changes and Contact

Updates to this policy will be published here with a revised "Last updated" date. For privacy questions or support, contact Butea Studio at `support@butea.io` or open an issue in this repository.

---

# TransReel 隐私政策

> 最后更新：2026 年 12 月 22 日
> 发布方：Butea Studio

TransReel 是一款自带 API Key（BYOK）的 Chrome 扩展，用于为在线视频和网页播客提供双语字幕、点词查义与语音转写字幕。Butea Studio 不为 TransReel 运行任何后端服务器，不需要注册账号，不包含统计或广告，也不会收到你的任何数据。

## TransReel 处理哪些数据

| 数据 | 去向 | 用途 |
|---|---|---|
| 官方双语字幕轨（YouTube / Netflix） | 仅在浏览器本机对齐处理，不发往任何 AI 或开发者服务器 | 零成本直接显示官方双语字幕 |
| 字幕原文与点击查询的词（含所在句子和视频标题） | 由浏览器直接发送给你选择并配置的翻译服务商（或你自己的本地/自建服务） | 完成你发起的 AI 翻译与语境点词释义 |
| 当前标签页音频或页面媒体流/音频文件 | 由浏览器直接发送给你选择的语音识别（ASR）服务商（或你自己的本地/自建 ASR 服务） | 在你主动点击开启时，为无字幕视频、直播和网页播客生成字幕 |
| 你的 API Key（如果你填了） | 保存在本机的 `chrome.storage.local`；仅作为身份凭证发给对应的服务商 | 代你调用所选服务 |
| 设置与用量估算（语言、字幕样式、服务地址、近 30 天本地估算） | 保存在本机的 `chrome.storage.local` | 记住你的偏好并展示本地估算费用 |
| 字幕与点词缓存 | 保存在本机的 `IndexedDB`（最长保留 7 天） | 避免重复发送和重复计费 |
| 当前会话逐字稿与脱敏诊断日志 | 保存在 `chrome.storage.session`，关闭浏览器后自动清空 | 支持侧边栏实时显示与本地排障（自动隐藏 API Key、Token 与签名 URL 参数） |

TransReel **不使用** `chrome.storage.sync`，不会通过此扩展把你的设置或 Key 同步到 Google 服务器。

## 第三方服务商

如果你填写了自己的云端 API Key，相关请求会由浏览器直接发往你选择的服务商，并受该服务商的隐私政策约束：

- **OpenAI:** https://openai.com/policies/privacy-policy
- **Google (Gemini):** https://policies.google.com/privacy
- **Anthropic (Claude):** https://www.anthropic.com/legal/privacy
- **DeepSeek:** https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html
- **阿里云（Qwen）:** https://www.alibabacloud.com/help/en/legal/latest/alibaba-cloud-international-website-privacy-policy
- **Deepgram:** https://deepgram.com/privacy
- **AssemblyAI:** https://www.assemblyai.com/legal/privacy-policy
- **Soniox:** https://soniox.com/privacy-policy

如果你连接本地或自建服务（如 Ollama、自建翻译服务或自建 WebSocket ASR 服务），数据仅发往你自己填写的地址。

## 我们不做的事与有限使用承诺

- 无统计、无跟踪、无广告、无遥测。
- 无账号体系，不向 Butea Studio 发送任何数据。
- 不出售用户数据，不向无关第三方转移数据，不用于信用评估或借贷用途。
- 不加载远程可执行代码，全部扩展脚本均打包在安装包内。

## 权限说明

- **`activeTab` 与 `tabCapture`**：仅在你主动点击开启 AI 语音字幕时捕获当前标签页音频。
- **`offscreen`**：在后台本地处理捕获到的音频流以支持实时转写。
- **`sidePanel`**：在页面旁显示播客实时字幕与视频剧本侧边栏。
- **`tabs` 与 `scripting`**：读取当前标签页标题与地址以标注逐字稿、拦截不可捕获的系统页，并在播客网页定位/同步播放进度。
- **`storage`**：在本机保存设置、API Key、缓存与用量估算。
- **限定站点权限（`host_permissions`）**：仅预授予 YouTube、Netflix、X/Twitter（及对应字幕与媒体 CDN）、上文列出的内置 AI/ASR 服务商 API，以及本机 `localhost` / `127.0.0.1`。安装时不申请 `<all_urls>`。
- **按需单域权限（`optional_host_permissions`）**：仅在你主动点击测试自定义自建服务地址，或在非预设播客站点开启预加载时，针对该单个域名弹出一次性授权。

## 你的控制权

- **清空字幕缓存**：设置 → 高级设置 → 备份与清除 → 清空字幕缓存。
- **清除已保存的 Key**：设置 → 高级设置 → 备份与清除 → 清除本机保存的 Key。
- **导出 / 导入设置**：导出的 JSON 文件包含你的 API Key，请妥善保管。
- **清空诊断日志**：设置 → 诊断日志 → 清空日志。
- **卸载扩展**：卸载 TransReel 会删除本机保存的全部扩展数据。

## 商标与非关联声明

TransReel 是 Butea Studio 开发的独立工具。YouTube、Netflix、X、Spotify 与 Apple Podcasts 均为其各自所有者的商标；TransReel 与上述平台无隶属、背书或赞助关系。

## 变更与联系

如数据处理方式发生变化，我们会更新本页面及顶部「最后更新」日期。如有隐私问题或支持需求，请联系 Butea Studio：`support@butea.io`（或在本仓库提交 issue）。
