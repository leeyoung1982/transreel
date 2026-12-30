# Chrome Web Store Listing — TransReel – AI Bilingual Subtitles

> Last Updated: 2026-12-30
> Version: 1.0.1
> Package: `dist/transreel-1.0.1-chrome.zip`

## Store Listing Metadata

**Extension Name** [REQUIRED]
TransReel – AI Bilingual Subtitles

**Short Description** [REQUIRED]
BYOK AI bilingual subtitles for YouTube, Netflix, X, and web podcasts with live speech-to-text transcription and translation.

**Category** [REQUIRED]
Productivity

**Single Purpose** [REQUIRED]
Displays synchronized bilingual subtitles, interactive word lookup, and transcript export for online videos and web podcasts.

**Primary Language** [REQUIRED]
English

### Localized Names & Short Descriptions (`public/_locales/*/messages.json`)

| Locale | Name (<= 75 chars) | Short Description (<= 132 chars) |
|--------|-------------------|----------------------------------|
| `en` (default) | TransReel – AI Bilingual Subtitles | BYOK AI bilingual subtitles for YouTube, Netflix, X, and web podcasts with live speech-to-text transcription and translation. |
| `zh_CN` | TransReel – AI 双语字幕 | BYOK AI 音视频双语字幕：支持 YouTube、Netflix、X 双语对照与网页播客/实时语音转写翻译。 |
| `zh_TW` | TransReel – AI 雙語字幕 | BYOK AI 影音雙語字幕：支援 YouTube、Netflix、X 雙語對照與網頁 Podcast／即時語音轉寫翻譯。 |
| `ja` | TransReel – AI 二言語字幕 | YouTube・Netflix・X・ポッドキャスト対応の BYOK AI 二言語字幕。リアルタイム音声認識と翻訳をサポート。 |
| `ko` | TransReel – AI 이중 자막 | YouTube, Netflix, X, 웹 팟캐스트용 BYOK AI 이중 자막 확장 프로그램. 실시간 음성 인식 및 번역 지원. |
| `th` | TransReel – ซับสองภาษา AI | ซับสองภาษา AI (BYOK) สำหรับ YouTube, Netflix, X และพอดแคสต์บนเว็บ พร้อมถอดเสียงและแปลแบบเรียลไทม์ |

---

## Detailed Descriptions (Plain Text, Ready to Paste)

### English (`en`)

Watch YouTube, Netflix, X videos, and web podcasts with synchronized bilingual subtitles, instant word lookup, and speech-to-text transcripts — using official captions for free or your own AI keys.

KEY FEATURES
• Smart subtitle priority — Automatically aligns official bilingual caption tracks at zero cost whenever available, translates single-language captions when no target track exists, and generates speech-to-text subtitles for uncaptioned videos and podcasts.
• Flexible viewing modes — Switch effortlessly between bilingual, translation-only, original-only, or off, with responsive subtitle sizing that adapts from compact feed players to fullscreen cinema.
• Focused listening tools — Blur the original line (E) or the translation line (R) independently and hover any subtitle to reveal it or pause playback.
• One-click word lookup — Click any word on the video overlay or transcript sidebar for contextual explanations tailored to your target language.
• Docked transcript sidebar & export — Follow the full clickable transcript alongside the video without blocking playback, search any phrase, jump straight to a line, and export to Markdown (.md) or SRT (.srt).
• Bring your own key (BYOK) & local models — Connect your own API keys for Qwen, OpenAI, DeepSeek, Gemini, or Claude, or point to your own self-hosted translation server. For podcasts and uncaptioned videos, connect Deepgram, AssemblyAI, Soniox, or a self-hosted transcription server.
• Built-in fallback & cost tracking — Configure an optional fallback provider for uninterrupted viewing and track estimated daily and 30-day usage locally.
• Multi-language interface — Available in English, Simplified Chinese, Traditional Chinese, Japanese, Korean, and Thai, with translation support for 14 target languages.

HOW TO USE
1. Install TransReel and open any video on YouTube, Netflix, or X, or any web podcast page.
2. Click the TransReel icon inside the player controls (or in the browser toolbar) to switch subtitle modes, blur original/translation lines, or open the transcript sidebar.
3. For videos that already offer official captions in your target language, bilingual subtitles work right away with no API key required.
4. For AI translation or speech-to-text on uncaptioned audio/video, open Settings (gear icon) and add your preferred cloud API key or self-hosted server address.

PRIVACY & DATA TRANSPARENCY
TransReel operates no developer backend servers, requires no account, and contains no ads or analytics. Official dual captions are aligned locally on your device. Your settings, API keys, subtitle cache, and usage estimates stay inside your browser. When you enable AI translation, word lookup, or speech-to-text, only the relevant subtitle text, clicked word, or tab audio is sent directly to the provider you chose.

PERMISSIONS EXPLAINED
• Site access (narrow host list + on-demand optional hosts) — Pre-configured only for YouTube, Netflix, X (and their caption/media CDNs), built-in AI/ASR APIs, and localhost. Custom self-hosted server URLs and third-party podcast sites request single-origin permission only when you click to test or use them.
• Tab audio capture — Used only when you click to start live speech-to-text subtitles for the active tab.
• Tabs & scripting — Reads the current tab title and page URL for transcript labeling and locates/syncs playback time on podcast pages when you use the transcript sidebar.
• Side panel & storage — Displays the live transcript panel beside the page and saves your preferences, keys, and cache locally on your device.

SUPPORT & AFFILIATION
Questions or feedback: support@butea.io
TransReel is an independent tool by Butea Studio and is not affiliated with YouTube, Netflix, X, Spotify, or Apple Podcasts.

Version 1.0.0 — Initial public release with 6-language UI, 14 translation targets, BYOK cloud & self-hosted support, transcript sidebar, and SRT/Markdown export.

### 简体中文 (`zh_CN`)

在 YouTube、Netflix、X 视频和网页播客上同步显示双语字幕、点词即查与语音转写逐字稿——优先零成本对齐官方双语字幕，也支持接入你自己的 AI 服务或本地模型。

核心功能
• 三级智能优先级 — 有官方双语字幕时直接零成本对齐；只有单语字幕时调用文本翻译；完全无字幕的视频或播客则支持一键开启语音转写与双语翻译。
• 灵活观看模式 — 随时切换双语对照、仅译文、仅原文或关闭；字幕字号会随小窗、正常播放器与全屏自动缩放。
• 专注听力训练 — 支持独立模糊遮挡原文（E）或译文（R），鼠标悬停即可显示并自动暂停播放。
• 点词语境释义 — 点击视频字幕或侧边栏中的任意单词，结合上下文生成目标语言释义。
• 侧边栏逐字稿与导出 — 侧边栏与视频并排显示不遮挡画面，支持关键词搜索、点击跳转播放，并导出 Markdown（.md）或 SRT（.srt）。
• 自带 Key（BYOK）与本地模型 — 翻译支持千问、OpenAI、DeepSeek、Gemini、Claude 及自建/本地服务；语音识别支持 Deepgram、AssemblyAI、Soniox 及自建识别服务。
• 备选容灾与本地估算 — 可配置备用服务自动接替，并在本机记录每日及近 30 天估算用量。
• 多语言界面 — 提供英语、简体中文、繁体中文、日语、韩语、泰语 6 种界面语言，支持 14 种目标翻译语言。

使用方式
1. 安装 TransReel 后打开 YouTube、Netflix、X 视频或任意网页播客。
2. 点击播放器内的 TransReel 图标（或浏览器工具栏图标），切换字幕模式、模糊遮挡或打开逐字稿侧边栏。
3. 影片本身已有目标语言官方字幕时，无需 API Key 即可直接观看双语字幕。
4. 如需 AI 翻译或无字幕音视频转写，点击齿轮图标进入设置页填入自己的 API Key 或自建服务地址。

隐私说明
TransReel 不设开发者后端服务器，不需要注册账号，无广告、无统计。官方双语字幕仅在本机对齐处理；设置、Key、缓存与用量估算保存在浏览器本地。开启 AI 翻译、点词释义或语音转写时，相关文字或音频仅直连你自行选择的服务商。

支持与声明
反馈与支持：support@butea.io
TransReel 由 Butea Studio 独立开发，与 YouTube、Netflix、X、Spotify 及 Apple Podcasts 无隶属或赞助关系。

### 繁體中文 (`zh_TW`)

在 YouTube、Netflix、X 影片與網頁 Podcast 上同步顯示雙語字幕、點詞查詢與語音轉寫逐字稿——優先零成本對齊官方雙語字幕，也支援串接你自己的 AI 服務或本機模型。

核心功能
• 三層智慧優先順序 — 有官方雙語字幕時直接零成本對齊；僅有單語字幕時進行文字翻譯；完全無字幕的影片或 Podcast 則支援一鍵開啟語音轉寫與雙語翻譯。
• 彈性觀看模式 — 隨時切換雙語對照、僅譯文、僅原文或關閉；字級隨視窗與全螢幕自動縮放。
• 專注聽力練習 — 可獨立模糊遮蔽原文（E）或譯文（R），滑鼠懸停即可顯示並自動暫停。
• 點詞語境釋義 — 點擊字幕或側邊欄中的任意單字，結合上下文提供目標語言解釋。
• 側邊欄逐字稿與匯出 — 側邊欄與影片並排顯示不遮擋畫面，支援搜尋、點擊跳轉播放，並匯出 Markdown（.md）或 SRT（.srt）。
• 自帶 Key（BYOK）與本機模型 — 翻譯支援 Qwen、OpenAI、DeepSeek、Gemini、Claude 與自建服務；語音辨識支援 Deepgram、AssemblyAI、Soniox 與自建服務。
• 備援與本機用量估算 — 可設定備用服務自動接手，並於本機記錄每日與近 30 天估算用量。
• 多語介面 — 支援 6 種介面語言與 14 種目標翻譯語言。

開始使用
安裝後開啟 YouTube、Netflix、X 或網頁 Podcast，點擊 TransReel 圖示即可使用。官方雙語影片免填 Key 即可直接觀看；如需 AI 翻譯或語音轉寫，點擊齒輪圖示前往設定填入自己的 Key 或自建服務位址。

隱私與支援
TransReel 無開發者後端伺服器、免帳號、無廣告與追蹤。所有設定與 Key 僅存於本機，AI 請求直接傳送至你選擇的服務商。
聯絡信箱：support@butea.io
TransReel 為 Butea Studio 獨立作品，與 YouTube、Netflix、X、Spotify 及 Apple Podcasts 無關聯。

### 日本語 (`ja`)

YouTube・Netflix・X の動画やウェブポッドキャストで、二言語字幕・ワンクリック単語検索・音声認識文字起こしを同期表示します。公式二言語字幕がある場合は無料で即利用でき、自分の API キーやセルフホストモデルも接続可能です。

主な機能
• スマート字幕優先順位 — 公式二言語字幕があればゼロコストで自動整列し、単言語字幕のみなら AI 翻訳、字幕のない動画やポッドキャストには音声認識＋翻訳を実行します。
• 柔軟な表示モード — 二言語・訳文のみ・原文のみ・オフを瞬時に切替。再生ウィンドウや全画面サイズに合わせて文字サイズが自動調整されます。
• リスニング学習 — 原文（E）と訳文（R）を個別にぼかし表示でき、カーソルを合わせると表示＆一時停止します。
• コンテキスト単語検索 — 字幕やサイドバーの単語をクリックすると、文脈に沿った意味を目標言語で表示します。
• スクリプトサイドバーと書き出し — 動画を隠さず横に並べて検索・クリックシークができ、Markdown（.md）や SRT（.srt）で書き出せます。
• BYOK・ローカル対応 — Qwen・OpenAI・DeepSeek・Gemini・Claude やセルフホスト翻訳サーバー、音声認識は Deepgram・AssemblyAI・Soniox やセルフホストサーバーに対応します。
• フォールバックとコスト見積もり — 予備サービスへの自動切替と、ローカル保存の 30 日間利用見積もりを備えています。
• 多言語対応 — 6 言語の UI と 14 の翻訳先言語に対応。

使い方
YouTube・Netflix・X またはポッドキャストを開き、TransReel アイコンからモードを切り替えるだけです。公式二言語字幕なら API キー不要ですぐ使えます。AI 翻訳や音声認識は歯車アイコンの設定画面から設定できます。

プライバシーとサポート
開発者サーバーなし・アカウント不要・広告や解析なし。設定とキーはブラウザ内に保存され、AI 処理時のみ選択したサービスへ直接送信されます。
お問い合わせ：support@butea.io
TransReel は Butea Studio による独立したツールであり、YouTube・Netflix・X・Spotify・Apple Podcasts とは提携していません。

### 한국어 (`ko`)

YouTube, Netflix, X 동영상 및 웹 팟캐스트에서 동기화된 이중 자막, 즉시 단어 검색, 음성 인식 스크립트를 제공합니다. 공식 이중 자막은 무료로 바로 사용하고, 필요할 때 본인의 API 키 또는 로컬 모델을 연결할 수 있습니다.

주요 기능
• 스마트 자막 우선순위 — 공식 이중 자막이 있으면 비용 없이 자동 정렬하고, 단일 자막만 있으면 AI 번역을, 자막이 없는 영상과 팟캐스트는 음성 인식 및 번역을 제공합니다.
• 유연한 보기 모드 — 이중 자막, 번역만, 원문만, 끄기를 자유롭게 전환하며 창 크기와 전체 화면에 맞춰 자막 크기가 자동 조절됩니다.
• 집중 듣기 도구 — 원문(E) 또는 번역(R)을 개별적으로 블러 처리하고 마우스를 올리면 표시되며 재생이 일시 정지됩니다.
• 문맥 단어 검색 — 자막이나 사이드바의 단어를 클릭해 문맥에 맞는 뜻을 목표 언어로 확인하세요.
• 대본 사이드바 및 내보내기 — 영상을 가리지 않는 사이드바에서 검색과 구간 이동을 지원하며 Markdown(.md) 및 SRT(.srt)로 내보낼 수 있습니다.
• BYOK 및 로컬 모델 — Qwen, OpenAI, DeepSeek, Gemini, Claude 및 자체 호스팅 번역 서버, 음성 인식은 Deepgram, AssemblyAI, Soniox 및 자체 서버를 지원합니다.
• 예비 서비스 및 로컬 비용 추정 — 기본 서비스 장애 시 자동 전환되며 일일 및 30일 사용량이 기기 로컬에만 기록됩니다.
• 다국어 인터페이스 — 6개 UI 언어와 14개 번역 대상 언어를 지원합니다.

사용 방법
YouTube, Netflix, X 또는 웹 팟캐스트를 열고 TransReel 아이콘을 클릭하세요. 공식 이중 자막 영상은 API 키 없이 바로 작동하며, AI 번역과 음성 인식은 톱니바퀴 설정에서 본인의 키나 서버를 연결해 사용합니다.

개인정보 및 지원
개발자 백엔드 서버 없음, 계정 불필요, 광고 및 분석 없음. 모든 설정과 키는 브라우저에 저장되며 요청은 선택한 제공업체로 직접 전송됩니다.
문의: support@butea.io
TransReel은 Butea Studio의 독립 도구이며 YouTube, Netflix, X, Spotify, Apple Podcasts와 제휴 관계가 없습니다.

### ภาษาไทย (`th`)

รับชมวิดีโอ YouTube, Netflix, X และพอดแคสต์บนเว็บพร้อมซับสองภาษา ค้นหาคำศัพท์ทันที และถอดเสียงแบบเรียลไทม์ ใช้ซับสองภาษาทางการได้ฟรี หรือเชื่อมต่อ API Key และโมเดลในเครื่องของคุณเอง

ฟีเจอร์หลัก
• ลำดับความสำคัญอัจฉริยะ — จัดแนวซับสองภาษาทางการโดยไม่มีค่าใช้จ่ายเมื่อมีให้ แปลซับภาษาเดียวด้วย AI และสร้างซับจากการถอดเสียงสำหรับวิดีโอหรือพอดแคสต์ที่ไม่มีซับ
• โหมดการดูที่ยืดหยุ่น — สลับระหว่างสองภาษา เฉพาะคำแปล เฉพาะต้นฉบับ หรือปิดได้ทันที พร้อมปรับขนาดตัวอักษรตามหน้าต่างและเต็มจอ
• ฝึกฟังอย่างมีสมาธิ — เบลอต้นฉบับ (E) หรือคำแปล (R) แยกกันได้ เลื่อนเมาส์เพื่อดูและหยุดวิดีโอชั่วคราว
• คลิกเพื่อดูความหมายคำศัพท์ — คลิกคำใดก็ได้ในซับหรือแถบบทซับเพื่อดูคำอธิบายตามบริบทในภาษาที่คุณเลือก
• แถบบทซับด้านข้างและส่งออกไฟล์ — แสดงบทซับข้างวิดีโอโดยไม่บังภาพ ค้นหาและคลิกข้ามฉากได้ พร้อมส่งออกเป็น Markdown (.md) หรือ SRT (.srt)
• BYOK และเซิร์ฟเวอร์ในเครื่อง — รองรับ Qwen, OpenAI, DeepSeek, Gemini, Claude และเซิร์ฟเวอร์แปลที่โฮสต์เอง รวมถึง Deepgram, AssemblyAI, Soniox และ ASR ในเครื่อง
• ระบบสำรองและประมาณการค่าใช้จ่าย — ตั้งบริการสำรองอัตโนมัติและติดตามการใช้งาน 30 วันแบบโลคัลได้
• รองรับหลายภาษา — อินเทอร์เฟซ 6 ภาษา และภาษาปลายทางการแปล 14 ภาษา

วิธีใช้งาน
เปิดวิดีโอ YouTube, Netflix, X หรือพอดแคสต์ แล้วคลิกไอคอน TransReel เพื่อสลับโหมด หากมีซับสองภาษาทางการอยู่แล้วสามารถใช้งานได้ทันทีโดยไม่ต้องใช้ API Key หากต้องการแปลด้วย AI หรือถอดเสียง ให้กดไอคอนเฟืองเพื่อตั้งค่าในหน้า Settings

ความเป็นส่วนตัวและการสนับสนุน
ไม่มีเซิร์ฟเวอร์ของนักพัฒนา ไม่ต้องมีบัญชี ไม่มีโฆษณาหรือการติดตาม ข้อมูลและการตั้งค่าทั้งหมดอยู่ในเบราว์เซอร์ของคุณ และคำขอ AI จะถูกส่งตรงไปยังผู้ให้บริการที่คุณเลือกเท่านั้น
ติดต่อ: support@butea.io
TransReel เป็นเครื่องมืออิสระโดย Butea Studio และไม่เกี่ยวข้องกับ YouTube, Netflix, X, Spotify หรือ Apple Podcasts

---

## Graphics & Assets

All promotional assets are stored under `store/screenshots/` (outside `dist/chrome-mv3/` so they never enter the Chrome extension ZIP). Regenerate anytime with `npm run shots`.

| Asset | Dimensions | Format / Alpha | Status | Path |
|-------|-----------|----------------|--------|------|
| Store Icon [REQUIRED] | 128×128 | PNG | ✅ Ready | `public/icons/icon128.png` |
| EN Screenshot 1 — Bilingual Video | 1280×800 | JPEG (no alpha) | ✅ Ready | `store/screenshots/en-1-bilingual.jpg` |
| EN Screenshot 2 — Sidebar & Word Lookup | 1280×800 | JPEG (no alpha) | ✅ Ready | `store/screenshots/en-2-sidebar-lookup.jpg` |
| EN Screenshot 3 — Podcast Side Panel | 1280×800 | JPEG (no alpha) | ✅ Ready | `store/screenshots/en-3-podcast-sidepanel.jpg` |
| EN Screenshot 4 — Blur Listening & Popup | 1280×800 | JPEG (no alpha) | ✅ Ready | `store/screenshots/en-4-popup-listening.jpg` |
| EN Screenshot 5 — Settings (BYOK & Local) | 1280×800 | JPEG (no alpha) | ✅ Ready | `store/screenshots/en-5-settings.jpg` |
| ZH Screenshot 1 — 视频双语对照 | 1280×800 | JPEG (no alpha) | ✅ Ready | `store/screenshots/zh-1-bilingual.jpg` |
| ZH Screenshot 2 — 点词与侧边栏 | 1280×800 | JPEG (no alpha) | ✅ Ready | `store/screenshots/zh-2-sidebar-lookup.jpg` |
| ZH Screenshot 3 — 播客双语字幕 | 1280×800 | JPEG (no alpha) | ✅ Ready | `store/screenshots/zh-3-podcast-sidepanel.jpg` |
| ZH Screenshot 4 — 遮译文与弹窗 | 1280×800 | JPEG (no alpha) | ✅ Ready | `store/screenshots/zh-4-popup-listening.jpg` |
| ZH Screenshot 5 — 设置页 | 1280×800 | JPEG (no alpha) | ✅ Ready | `store/screenshots/zh-5-settings.jpg` |
| Small Promo Tile [RECOMMENDED] | 440×280 | JPEG (no alpha) | ✅ Ready | `store/screenshots/promo-440x280.jpg` |
| Marquee Promo Tile [OPTIONAL] | 1400×560 | JPEG (no alpha) | ✅ Ready | `store/screenshots/marquee-1400x560.jpg` |

---

## Permissions Justification

| Permission | Type | Justification |
|------------|------|---------------|
| `activeTab` | permissions | Required alongside `tabCapture` to authorize capturing audio from the active tab when the user clicks the extension action to start live subtitles or speech-to-text transcription. |
| `storage` | permissions | Stores user settings, UI/target language preferences, user-provided API keys, and local 30-day usage estimates in `chrome.storage.local`, plus ephemeral live transcript segments and redacted diagnostic logs in `chrome.storage.session`. Does not use `chrome.storage.sync`. |
| `tabs` | permissions | Reads the active tab's URL and title in the popup and side panel to detect supported video sites, label saved transcripts/exports, and guard against running audio capture on restricted browser pages (`chrome://`, etc.). |
| `tabCapture` | permissions | Captures the active tab's audio stream strictly upon explicit user click so uncaptioned videos, livestreams, and web podcasts can be transcribed into subtitles using the user's chosen ASR provider. |
| `offscreen` | permissions | Hosts Web Audio processing (`AudioWorklet`) and live streaming audio capture inside an MV3 offscreen document because service workers cannot access media streams or audio contexts directly. |
| `sidePanel` | permissions | Displays the live podcast transcription and synchronized video transcript interface in Chrome's native Side Panel beside the webpage without obscuring video playback. |
| `scripting` | permissions | Injects small user-initiated scripts into the active tab when running podcast transcription to locate `<audio>`/`<video>` media URLs, read current playback time for subtitle highlighting, and seek playback when a user clicks a transcript line. |
| Video sites, CDNs, built-in AI/ASR APIs & localhost | `host_permissions` | Scoped strictly to YouTube (`*.youtube.com`, `*.googlevideo.com`), Netflix (`*.netflix.com`, `*.nflxvideo.net`), X/Twitter (`x.com`, `*.x.com`, `twitter.com`, `*.twitter.com`, `*.twimg.com`), the 8 built-in BYOK AI/ASR API endpoints (OpenAI, DeepSeek, Gemini, Anthropic, Qwen/DashScope, Deepgram, AssemblyAI, Soniox), and `localhost` / `127.0.0.1` for local models. No `<all_urls>` is requested at install time. |
| Custom servers & third-party podcast sites | `optional_host_permissions` (`https://*/*`, `http://*/*`) | Requested dynamically for a single origin only upon explicit user click (e.g., clicking Detect / Save & Test for a custom self-hosted endpoint, or starting podcast preloading on an unlisted podcast domain). Users can decline and still use live tab capture or built-in providers. |

---

## Privacy & Data Use

### Data Collection

**Does the extension collect user data?** Yes — strictly to store optional user-entered API keys locally and transmit user-initiated requests directly from the browser to the third-party AI/ASR provider explicitly chosen by the user. Zero data is sent to the developer (Butea Studio).

| Data Type | Collected? | Transmitted Off-Device? | Purpose | Shared with Third Parties? |
|-----------|-----------|------------------------|---------|---------------------------|
| Personally identifiable info | No | No | — | No |
| Health info | No | No | — | No |
| Financial info | No | No | — | No |
| Authentication info | Yes (only if user enters an API key) | Only as auth header to the matching provider the user configured | Authenticate user-configured BYOK translation or ASR requests | Only the specific provider the user selected |
| Personal communications | No | No | — | No |
| Location | No | No | — | No |
| Web history | No | No | — | No |
| User activity | No | No | — | No |
| Website content | Yes (only when AI translation, word lookup, or cloud ASR is actively enabled) | Yes (direct to user-selected provider; zero off-device traffic for official dual captions or local models) | Perform user-initiated subtitle translation, contextual word lookup, and speech-to-text transcription | Only the specific AI/ASR provider selected and configured by the user |

### Remote Code & Data Use Certification
- **Remote code:** No. All JS/CSS/HTML is bundled inside `dist/transreel-1.0.1-chrome.zip`.
- [x] Data is NOT sold to third parties
- [x] Data is NOT used for purposes unrelated to the extension's core functionality
- [x] Data is NOT used for creditworthiness or lending purposes

## Privacy Policy

**Privacy Policy URL** [REQUIRED]
`https://github.com/leeyoung1982/transreel/blob/main/PRIVACY.md`

> Pre-submit check: ensure `github.com/leeyoung1982/transreel` is pushed with `PRIVACY.md` on `main` and switched to Public so the URL returns HTTP 200 without login before clicking Submit.

## Distribution & Developer Info

- **Visibility:** Public
- **Regions:** All regions
- **Publisher Name** [REQUIRED]: Butea Studio
- **Contact Email** [REQUIRED]: `support@butea.io`
- **Support URL / Email** [RECOMMENDED]: `https://github.com/leeyoung1982/transreel/issues` (or `support@butea.io`)
- **Homepage URL** [RECOMMENDED]: `https://github.com/leeyoung1982/transreel`

## CWS Dashboard Submission Runbook

1. **Package tab:** Upload `dist/transreel-1.0.1-chrome.zip` (version `1.0.1`).
2. **Store Listing tab:**
   - Primary language `English`: copy **Detailed Description (`en`)**, Category `Productivity`.
   - Upload `en-1..5` (1280×800), `promo-440x280.jpg` (440×280), optional `marquee-1400x560.jpg` (1400×560), and `public/icons/icon128.png` (128×128).
   - Add localized listings (`zh_CN`, `zh_TW`, `ja`, `ko`, `th`) using the corresponding sections above; for `zh_CN`, upload `zh-1..5`.
3. **Privacy Practices tab:**
   - Paste **Single Purpose** statement.
   - Paste each row from **Permissions Justification**.
   - Remote code: select **No, I am not using remotely hosted code**.
   - Check `Website content` and `Authentication info` (matching the table above), plus all 3 Limited Use certifications.
   - Paste the live public HTTPS URL for `PRIVACY.md`.
4. **Distribution & Contact:** Set `Public`, `All regions`, verify Contact Email in Account tab.
5. **Notes for Reviewers:** Paste the **Reviewer Testing Guide** below.
6. **Submit for Review** (recommended: choose *Deferred publishing* or standard publish once approved).

## Review Notes

### Reviewer Testing Guide (Paste into CWS "Notes for reviewers")
TransReel is a BYOK (Bring Your Own Key) extension with zero developer servers. Core bilingual subtitle functionality can be verified **immediately with zero API key**:

1. Open any YouTube video that includes official English captions plus another official language track (for example, TED talks on `youtube.com`).
2. Ensure your target language in TransReel Settings (gear icon in the extension popup) matches one of the video's official subtitle tracks (e.g., Spanish, Japanese, or Simplified Chinese).
3. Play the video and click the TransReel icon in the player toolbar (or browser toolbar popup): bilingual subtitles display immediately at zero cost using official captions.
4. Test switching display modes (Bilingual / Translation only / Original only / Off), toggling Blur Original (E) / Blur Translation (R), opening the transcript sidebar (B), searching cues, clicking a line to seek playback, and exporting SRT or Markdown.
5. AI translation, contextual word lookup, and speech-to-text transcription for uncaptioned videos/podcasts require the user's own API key (or a self-hosted endpoint) configured in Settings. All requests go directly from the browser to the user's chosen provider.

### Known Issues / Limitations
- None blocking submission. `<all_urls>` was replaced with explicit `host_permissions` + on-demand `optional_host_permissions` (`https://*/*`, `http://*/*`), and podcast preload sync is driven by the open Side Panel to prevent MV3 service worker idle suspension.
- Before clicking Submit: push the clean commit to `main` on `github.com/leeyoung1982/transreel` and switch the repository visibility to **Public** so the Privacy Policy URL returns HTTP 200 without login.

## Version History

| Version | Date | Changes | Status |
|---------|------|---------|--------|
| 1.0.1 | 2026-12-30 | Fixed dropped words/cues in Netflix TTML/WebVTT, YouTube JSON3/XML, and X VTT parsing & overlap merging (plus Netflix track diagnostic logging); added LR-style local sliding dialogue timeline bar for Netflix & YouTube with ControlDock toggle, hover preview, click-to-jump, and native-control lift; added fullscreen quiet-seek and full key interception for `A`/`S`/`D` shortcuts. | Ready for Submit |
| 1.0.0 | 2026-12-22 | Initial public open-source release: YouTube/Netflix/X bilingual subtitles, web podcast live & preloaded ASR with Side Panel SW keep-alive heartbeat, docked transcript sidebar, 6 UI locales, 14 translation targets, BYOK cloud & self-hosted support with narrowed `host_permissions` + on-demand `optional_host_permissions`, SRT/MD export, MIT LICENSE, `support@butea.io`, and GitHub Privacy Policy URL. | Published |
