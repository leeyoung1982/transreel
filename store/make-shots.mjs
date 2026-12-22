// Chrome Web Store listing image generator for TransReel.
//
//   node store/make-shots.mjs             # generate all 12 images (en, zh, promo, marquee)
//   node store/make-shots.mjs en promo    # generate a subset
//
// Real compiled extension pages (options.html, popup.html, sidepanel.html) are loaded from
// dist/chrome-mv3/ with shots-src/chrome-stub.js standing in for chrome.* APIs. Video player
// overlays and the docked transcript sidebar reuse src/ui/overlay.css verbatim inside Shadow DOM.
// Output: 24-bit RGB JPEGs (zero alpha channel) in store/screenshots/.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const EXT = path.join(ROOT, 'dist', 'chrome-mv3');
const SCENES = path.join(HERE, 'shots-src', 'scenes');
const OUT = path.join(HERE, 'screenshots');
const STUB = fs.readFileSync(path.join(HERE, 'shots-src', 'chrome-stub.js'), 'utf8');
const OVERLAY_CSS = fs.readFileSync(path.join(ROOT, 'src', 'ui', 'overlay.css'), 'utf8');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'transreel-shots-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const CHROME_CANDIDATES = [
  process.env.CHROME,
  path.join(
    os.homedir(),
    'Library/Caches/ms-playwright/chromium-1228/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
  ),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
const CHROME = CHROME_CANDIDATES.find((p) => fs.existsSync(p));
if (!CHROME) throw new Error('No Chrome / Chromium binary found');

const VIEW_W = 1120;
const VIEW_H = 616;
const BAR_H = 40;
const WEB = { w: 1120, h: 616, s: 1 };

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
};

const mem = new Map();
const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
  const send = (body, type) => {
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(body);
  };
  if (mem.has(urlPath)) {
    const item = mem.get(urlPath);
    return send(item.body, item.type);
  }
  if (urlPath.startsWith('/scenes/')) {
    const file = path.normalize(path.join(SCENES, urlPath.slice('/scenes/'.length)));
    if (file.startsWith(SCENES) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      return send(fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
    }
  }
  const rel = urlPath === '/' ? 'options.html' : urlPath.replace(/^\/+/, '');
  const extFile = path.normalize(path.join(EXT, rel));
  if (extFile.startsWith(EXT) && fs.existsSync(extFile) && fs.statSync(extFile).isFile()) {
    return send(fs.readFileSync(extFile), MIME[path.extname(extFile)] || 'application/octet-stream');
  }
  res.writeHead(404).end('not found: ' + urlPath);
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
console.log(`[make-shots] using ${path.basename(CHROME)} on ${ORIGIN}`);
const put = (name, body, type) => {
  mem.set(`/mem/${name}`, { body, type });
  return `${ORIGIN}/mem/${name}`;
};

const ICON = `${ORIGIN}/icons/icon128.png`;
const FONT = `-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", "Helvetica Neue", sans-serif`;
const GEAR_SVG = (size = 14) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>`;

const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    '--no-sandbox',
    '--disable-gpu',
    '--no-first-run',
    '--no-proxy-server',
    '--disable-crash-reporter',
    '--disable-breakpad',
    '--hide-scrollbars',
    '--remote-debugging-port=0',
    `--user-data-dir=${TMP}/profile`,
    '--window-size=1440,900',
    'about:blank',
  ],
  { stdio: ['ignore', 'ignore', 'pipe'] },
);

const cleanup = () => {
  try {
    chrome.kill('SIGKILL');
  } catch {
    /* ignore */
  }
  try {
    fs.rmSync(TMP, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
};
process.on('exit', cleanup);

const wsUrl = await new Promise((resolve, reject) => {
  let buf = '';
  let settled = false;
  const timer = setTimeout(() => {
    if (!settled) {
      settled = true;
      reject(new Error(`Chromium did not start in time: ${buf.slice(0, 400)}`));
    }
  }, 20000);
  chrome.stderr.on('data', (chunk) => {
    if (settled) return;
    buf += chunk;
    const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
    if (m) {
      settled = true;
      clearTimeout(timer);
      resolve(m[1]);
    }
  });
});

const ws = new WebSocket(wsUrl);
await new Promise((res, rej) => {
  ws.onopen = res;
  ws.onerror = rej;
});

let msgId = 0;
const pending = new Map();
const listeners = new Set();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result);
  } else {
    for (const fn of listeners) fn(m);
  }
};
const cdp = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = ++msgId;
    const timer = setTimeout(() => {
      if (pending.has(id)) {
        pending.delete(id);
        reject(new Error(`CDP timeout after 15000ms: ${method}`));
      }
    }, 15000);
    pending.set(id, {
      resolve: (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });

async function openTab({ w, h, s = 1, shot }) {
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
  const send = (m, p) => cdp(m, p, sessionId);
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: 'light' }],
  });
  if (shot) {
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `window.__SHOT = ${JSON.stringify(shot)};\n${STUB}`,
    });
  }
  const tab = {
    size: (w2, h2) =>
      send('Emulation.setDeviceMetricsOverride', {
        width: w2,
        height: h2,
        deviceScaleFactor: s,
        mobile: false,
      }),
    async goto(url) {
      const loaded = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          listeners.delete(fn);
          reject(new Error(`Page.loadEventFired timeout after 15000ms: ${url}`));
        }, 15000);
        const fn = (m) => {
          if (m.method === 'Page.loadEventFired' && m.sessionId === sessionId) {
            clearTimeout(timer);
            listeners.delete(fn);
            resolve();
          }
        };
        listeners.add(fn);
      });
      await send('Page.navigate', { url });
      await loaded;
      await tab.eval('document.fonts.ready.then(() => 1)');
      await wait(260);
    },
    async eval(expression) {
      const r = await send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      if (r.exceptionDetails) {
        throw new Error('eval error: ' + JSON.stringify(r.exceptionDetails).slice(0, 600));
      }
      return r.result.value;
    },
    async until(expression, what, ms = 12000) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await tab.eval(expression)) return;
        await wait(80);
      }
      throw new Error(`Timed out waiting for ${what}`);
    },
    async capture(format = 'png', quality) {
      const r = await send('Page.captureScreenshot', { format, quality });
      return Buffer.from(r.data, 'base64');
    },
    close: () => cdp('Target.closeTarget', { targetId }),
  };
  await tab.size(w, h);
  return tab;
}

function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

const SETS = {
  en: {
    navLang: 'en-US',
    uiLang: 'en',
    targetLang: 'English',
    provider: 'openai',
    model: 'gpt-5-mini',
    baseUrl: 'https://api.openai.com/v1',
    modelLabel: 'OpenAI · gpt-5-mini',
    captions: {
      bilingual: 'Bilingual subtitles for every video',
      sidebar: 'Click any word & follow the transcript',
      podcast: 'Live subtitles for web podcasts',
      popup: 'Focused listening & one-click controls',
      settings: 'Bring your own key — or run locally',
    },
    hosts: {
      video: 'youtube.com/watch?v=design-craft',
      cinema: 'netflix.com/watch/evening-cafe',
      podcast: 'podcasts.example/modern-design-voices',
      settings: 'TransReel Settings',
    },
    keynote: {
      orig: 'Las mejores herramientas desaparecen en el momento exacto en que empiezas a pensar.',
      trans: 'The best tools disappear at the exact moment you start to think.',
      title: 'Designing Quiet Software · Annual Keynote',
      time: '14:28 / 42:10',
      pct: 34,
    },
    cinema: {
      origPrefix: 'C’est une soirée ',
      origWord: 'inoubliable',
      origSuffix: ' que je ne voulais jamais voir finir.',
      trans: 'It’s an unforgettable evening that I never wanted to see end.',
      title: 'Le Café du Soir',
      time: '27:14 / 1:48:05',
      pct: 25,
      wordCard: {
        word: 'inoubliable',
        body: 'In context: unforgettable, impossible to forget.\nPart of speech: Adjective (m./f. singular)\nRoot: in- (not) + oublier (to forget) + -able\nExample: Un voyage inoubliable — an unforgettable trip.',
        footLeft: 'OpenAI · gpt-5-mini',
        footRight: '310ms · $0.0002',
      },
      cues: [
        { time: '27:02', orig: 'Tu te souviens de ce café près de la rivière\u00a0?', trans: 'Do you remember that cafe near the river?' },
        { time: '27:08', orig: 'Oui, on y restait parler jusqu’à la tombée de la nuit.', trans: 'Yes, we stayed there talking until nightfall.' },
        { time: '27:14', orig: 'C’est une soirée inoubliable que je ne voulais jamais voir finir.', trans: 'It’s an unforgettable evening that I never wanted to see end.', active: true },
        { time: '27:22', orig: 'La lumière d’automne changeait tout sur les tables en bois.', trans: 'The autumn light transformed everything on the wooden tables.' },
        { time: '27:29', orig: 'On devrait y retourner avant la fin du mois.', trans: 'We should go back there before the end of the month.' },
        { time: '27:36', orig: 'Promis. Cette fois, j’apporterai mon appareil photo.', trans: 'Promise. This time I’ll bring my camera.' },
      ],
      labels: {
        modeBilingual: 'Bilingual',
        modeTrans: 'Trans',
        modeOrig: 'Orig',
        search: 'Search original or translation…',
        cueMeta: '142 cues · Official dual',
      },
    },
    podcast: {
      show: 'Modern Design Voices',
      episode: 'Ep. 42 · Quiet Tools That Last',
      summary: 'A candid conversation with industrial and software designers about restraint, tactile feedback, and crafting calm everyday products.',
      elapsed: '18:42',
      total: '46:15',
      pct: 40,
      tabTitle: 'Ep. 42 · Quiet Tools That Last',
      wordLookup: {
        text: 'In context: everyday, ordinary, part of daily life.\nPart of speech: Adjective (f. plural)\nBase form: cotidiano / cotidiana\nExample: Las herramientas cotidianas — everyday tools.',
        modelLabel: 'OpenAI · gpt-5-mini',
        cost: 0.00018,
      },
      segments: [
        { id: 1, startMs: 1106000, endMs: 1114000, original: 'Cuando diseñamos para la vida diaria, cada elemento extra pide atención.', translation: 'When we design for daily life, every extra element asks for attention.' },
        { id: 2, startMs: 1114000, endMs: 1122000, original: 'Lo difícil no es añadir funciones nuevas, sino decidir qué quitar.', translation: 'The hard part isn’t adding new features, it’s deciding what to remove.' },
        { id: 3, startMs: 1122000, endMs: 1130000, original: 'Las herramientas cotidianas deben sentirse tranquilas incluso después de años.', translation: 'Everyday tools should still feel calm even after years of use.' },
        { id: 4, startMs: 1130000, endMs: 1138000, original: 'Ahí es donde el ritmo y la tipografía trabajan sin hacer ruido.', translation: 'That’s where rhythm and typography do their work without making noise.' },
        { id: 5, startMs: 1138000, endMs: 1146000, original: 'Si el usuario sonríe y sigue adelante, el diseño cumplió su papel.', translation: 'If the user smiles and keeps moving, the design did its job.' },
      ],
      activeIndex: 2,
      clickWord: 'cotidianas',
    },
    popup: {
      totalCues: 142,
      strategy: 'native-dual',
      statusText: 'Official dual aligned · $0',
    },
  },
  zh: {
    navLang: 'zh-CN',
    uiLang: 'zh-CN',
    targetLang: '简体中文',
    provider: 'qwen-mt-cn',
    model: 'qwen-mt-turbo',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    modelLabel: '千问AI平台 · qwen-mt-turbo',
    captions: {
      bilingual: '视频双语对照，原译同步',
      sidebar: '点词即查，侧边栏对照剧本',
      podcast: '网页播客也能出双语字幕',
      popup: '遮译文练听力，一键切模式',
      settings: '自有 Key 直连，也支持本地模型',
    },
    hosts: {
      video: 'youtube.com/watch?v=design-craft',
      cinema: 'netflix.com/watch/evening-cafe',
      podcast: 'podcasts.example/modern-design-voices',
      settings: 'TransReel 设置',
    },
    keynote: {
      orig: 'The best tools disappear at the exact moment you start to think.',
      trans: '最好的工具，会在你开始思考的那一刻隐去存在感。',
      title: '设计克制的软件 · 年度主题演讲',
      time: '14:28 / 42:10',
      pct: 34,
    },
    cinema: {
      origPrefix: 'It’s an ',
      origWord: 'unforgettable',
      origSuffix: ' evening I never wanted to end.',
      trans: '这是一个难忘的夜晚，真希望它永远不要结束。',
      title: '晚间咖啡馆',
      time: '27:14 / 1:48:05',
      pct: 25,
      wordCard: {
        word: 'unforgettable',
        body: '语境义：难以忘怀的、刻骨铭心的\n词性：形容词\n构词：un-（不）+ forget（忘记）+ -able\n例句：An unforgettable trip — 一次难忘的旅行。',
        footLeft: '千问AI平台 · qwen-mt-turbo',
        footRight: '260ms · ¥0.0008',
      },
      cues: [
        { time: '27:02', orig: 'Do you remember that small cafe near the river?', trans: '你还记得河边那家小咖啡馆吗？' },
        { time: '27:08', orig: 'Yes, we stayed there talking until nightfall.', trans: '记得，我们常在那里聊到天黑。' },
        { time: '27:14', orig: 'It’s an unforgettable evening I never wanted to end.', trans: '这是一个难忘的夜晚，真希望它永远不要结束。', active: true },
        { time: '27:22', orig: 'The autumn light transformed everything on the wooden tables.', trans: '秋日的光线让木桌上的万物都变了模样。' },
        { time: '27:29', orig: 'We should go back there before the end of the month.', trans: '我们月底前应该再回去一趟。' },
        { time: '27:36', orig: 'Promise. This time I’ll bring my camera.', trans: '说定了，这次我把相机带上。' },
      ],
      labels: {
        modeBilingual: '双语',
        modeTrans: '仅译',
        modeOrig: '仅原',
        search: '搜索原文或译文…',
        cueMeta: '142 句 · 官方双轨',
      },
    },
    podcast: {
      show: 'Modern Design Voices',
      episode: 'Ep. 42 · Quiet Tools That Last',
      summary: '与工业设计师和软件作者聊聊产品克制、触感反馈，以及如何打造经得起时间检验的日常工具。',
      elapsed: '18:42',
      total: '46:15',
      pct: 40,
      tabTitle: 'Ep. 42 · Quiet Tools That Last',
      wordLookup: {
        text: '语境义：日常的、每天都会遇到的\n词性：形容词\n搭配：everyday tools — 日常工具\n近义词：daily, ordinary',
        modelLabel: '千问AI平台 · qwen-mt-turbo',
        cost: 0.0008,
      },
      segments: [
        { id: 1, startMs: 1106000, endMs: 1114000, original: 'When we design for daily life, every extra element asks for attention.', translation: '当我们为日常生活设计时，每一个多余的元素都会争夺注意力。' },
        { id: 2, startMs: 1114000, endMs: 1122000, original: 'The hard part isn’t adding new features, it’s deciding what to remove.', translation: '难的从来不是增加新功能，而是决定删掉什么。' },
        { id: 3, startMs: 1122000, endMs: 1130000, original: 'Everyday tools should still feel calm even after years of use.', translation: '日常工具即便用了很多年，依然应该让人感到从容安静。' },
        { id: 4, startMs: 1130000, endMs: 1138000, original: 'That’s where rhythm and typography do their work without making noise.', translation: '这正是节奏感与排版在无声中发挥作用的地方。' },
        { id: 5, startMs: 1138000, endMs: 1146000, original: 'If the user smiles and keeps moving, the design did its job.', translation: '如果用户会心一笑然后继续前行，设计就完成了它的使命。' },
      ],
      activeIndex: 2,
      clickWord: 'Everyday',
    },
    popup: {
      totalCues: 142,
      strategy: 'native-dual',
      statusText: '官方双轨对齐 · 本集 ¥0',
    },
  },
};

function makeSettings(set, overrides = {}) {
  return {
    uiLang: set.uiLang,
    provider: set.provider,
    apiKey: 'demo-placeholder-not-a-real-key',
    model: set.model,
    baseUrl: set.baseUrl,
    targetLang: set.targetLang,
    fallbackEnabled: false,
    fallbackProvider: 'gemini',
    fallbackApiKey: '',
    fallbackModel: 'gemini-2.5-flash',
    fallbackBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    subtitlePrefs: {
      displayMode: 'bilingual',
      preferNativeDual: true,
      blurOriginal: false,
      blurTranslation: false,
      hoverPause: true,
      autoPause: false,
      sidebarDefault: false,
      fontSize: 22,
      bgOpacity: 0.78,
      bottomOffsetPct: 8,
      shortcutsEnabled: true,
      ...overrides,
    },
    asr: {
      provider: 'deepgram',
      apiKey: 'demo-placeholder-not-a-real-key',
      wsUrl: 'wss://api.deepgram.com/v1/listen',
      language: 'auto',
      model: 'nova-3',
    },
  };
}

/* ---------------- Player / Sidebar HTML scenes using real overlay.css ---------------- */
function playerBaseStyles() {
  return `
    * { box-sizing: border-box; }
    html, body { margin: 0; width: ${VIEW_W}px; height: ${VIEW_H}px; overflow: hidden; background: #0c0e11; font-family: ${FONT}; -webkit-font-smoothing: antialiased; }
    .stage { position: relative; width: 100%; height: 100%; display: flex; }
    .video-pane { position: relative; flex: 1; height: 100%; overflow: hidden; background: #0c0e11; }
    .video-pane img.bg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; object-position: center 25%; display: block; }
    .scrim-top { position: absolute; left: 0; right: 0; top: 0; height: 110px; background: linear-gradient(to bottom, rgba(8,10,13,.68), rgba(8,10,13,0)); pointer-events: none; }
    .scrim-bot { position: absolute; left: 0; right: 0; bottom: 0; height: 220px; background: linear-gradient(to top, rgba(8,10,13,.88), rgba(8,10,13,.38) 55%, rgba(8,10,13,0)); pointer-events: none; }
    .vid-title { position: absolute; left: 26px; top: 20px; color: rgba(255,255,255,.92); font-size: 16px; font-weight: 600; text-shadow: 0 2px 8px rgba(0,0,0,.6); }
    .ctrl-bar { position: absolute; left: 22px; right: 22px; bottom: 14px; display: flex; flex-direction: column; gap: 10px; pointer-events: none; }
    .prog-track { width: 100%; height: 4px; border-radius: 2px; background: rgba(255,255,255,.26); position: relative; }
    .prog-fill { height: 100%; border-radius: 2px; background: #ff5a05; }
    .ctrl-row { display: flex; align-items: center; justify-content: space-between; color: rgba(255,255,255,.92); font-size: 12.5px; }
    .ctrl-left, .ctrl-right { display: flex; align-items: center; gap: 16px; }
    .ctrl-icon { width: 18px; height: 18px; display: inline-flex; align-items: center; justify-content: center; opacity: .9; }
    .ctrl-brand { width: 24px; height: 24px; border-radius: 6px; box-shadow: 0 0 0 2px rgba(255,90,5,.75); }
    .sidebar-slot { position: relative; width: 340px; height: 100%; flex: none; }
  `;
}

function playerControlsMarkup(time, pct) {
  return `
    <div class="ctrl-bar">
      <div class="prog-track"><div class="prog-fill" style="width:${pct}%"></div></div>
      <div class="ctrl-row">
        <div class="ctrl-left">
          <span class="ctrl-icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4.5" height="16" rx="1"/><rect x="13.5" y="4" width="4.5" height="16" rx="1"/></svg></span>
          <span class="ctrl-icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 5 6 9H2v6h4l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/></svg></span>
          <span style="font-variant-numeric:tabular-nums;color:rgba(255,255,255,.85)">${time}</span>
        </div>
        <div class="ctrl-right">
          <img class="ctrl-brand" src="${ICON}" alt="TransReel" />
          <span class="ctrl-icon">${GEAR_SVG(16)}</span>
          <span class="ctrl-icon"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg></span>
        </div>
      </div>
    </div>
  `;
}

function buildKeynoteHtml(set) {
  const k = set.keynote;
  return `<!doctype html><html><head><meta charset="utf-8"><style>${playerBaseStyles()}</style></head><body>
    <div class="stage">
      <div class="video-pane">
        <img class="bg" src="${ORIGIN}/scenes/video-keynote.png" alt="" />
        <div class="scrim-top"></div>
        <div class="scrim-bot"></div>
        <div class="vid-title">${k.title}</div>
        <div id="host-mount"></div>
        ${playerControlsMarkup(k.time, k.pct)}
      </div>
    </div>
    <script>
      const host = document.createElement('div');
      host.id = 'butea-sub-host';
      document.querySelector('#host-mount').appendChild(host);
      const shadow = host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = ${JSON.stringify(OVERLAY_CSS)};
      shadow.appendChild(style);
      const root = document.createElement('div');
      root.className = 'bs-root';
      root.innerHTML = \`
        <div class="bs-sub-wrap" style="bottom: 66px; max-width: 90%; width: max-content;">
          <div class="bs-sub-box" style="background: rgba(12,14,17,0.74);">
            <div class="bs-line-orig" style="font-size: 21px;">${k.orig}</div>
            <div class="bs-line-trans" style="font-size: 19.5px;">${k.trans}</div>
          </div>
        </div>\`;
      shadow.appendChild(root);
    </script>
  </body></html>`;
}

function buildBlurListeningHtml(set) {
  const c = set.cinema;
  return `<!doctype html><html><head><meta charset="utf-8"><style>${playerBaseStyles()}</style></head><body>
    <div class="stage">
      <div class="video-pane">
        <img class="bg" src="${ORIGIN}/scenes/video-cinema.png" alt="" />
        <div class="scrim-top"></div>
        <div class="scrim-bot"></div>
        <div class="vid-title">${c.title}</div>
        <div id="host-mount"></div>
        ${playerControlsMarkup(c.time, c.pct)}
      </div>
    </div>
    <script>
      const host = document.createElement('div');
      host.id = 'butea-sub-host';
      document.querySelector('#host-mount').appendChild(host);
      const shadow = host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent = ${JSON.stringify(OVERLAY_CSS)};
      shadow.appendChild(style);
      const root = document.createElement('div');
      root.className = 'bs-root';
      root.innerHTML = \`
        <div class="bs-sub-wrap" style="bottom: 66px; left: 32px; transform: none; max-width: 686px;">
          <div class="bs-sub-box" style="background: rgba(12,14,17,0.78);">
            <div class="bs-line-orig" style="font-size: 19.5px;">${c.origPrefix}${c.origWord}${c.origSuffix}</div>
            <div class="bs-line-trans bs-blurred" style="font-size: 18px;">${c.trans}</div>
          </div>
        </div>\`;
      shadow.appendChild(root);
    </script>
  </body></html>`;
}

function buildSidebarLookupHtml(set) {
  const c = set.cinema;
  const itemsMarkup = c.cues
    .map(
      (cue) => `
      <div class="bs-sb-item${cue.active ? ' active' : ''}">
        <div class="bs-sb-time">${cue.time}</div>
        <div class="bs-sb-orig">${cue.orig}</div>
        <div class="bs-sb-trans">${cue.trans}</div>
      </div>`,
    )
    .join('');

  return `<!doctype html><html><head><meta charset="utf-8"><style>${playerBaseStyles()}</style></head><body>
    <div class="stage">
      <div class="video-pane">
        <img class="bg" src="${ORIGIN}/scenes/video-cinema.png" alt="" />
        <div class="scrim-top"></div>
        <div class="scrim-bot"></div>
        <div class="vid-title">${c.title}</div>
        <div id="host-mount"></div>
        ${playerControlsMarkup(c.time, c.pct)}
      </div>
      <div class="sidebar-slot" id="sb-mount"></div>
    </div>
    <script>
      const host = document.createElement('div');
      host.id = 'butea-sub-host';
      document.querySelector('#host-mount').appendChild(host);
      const shadow = host.attachShadow({ mode: 'open' });
      const s1 = document.createElement('style');
      s1.textContent = ${JSON.stringify(OVERLAY_CSS)};
      shadow.appendChild(s1);
      const root = document.createElement('div');
      root.className = 'bs-root';
      root.innerHTML = \`
        <div class="bs-sub-wrap" style="bottom: 68px; max-width: 92%;">
          <div class="bs-sub-box" style="background: rgba(12,14,17,0.78);">
            <div class="bs-line-orig" style="font-size: 19px;">${c.origPrefix}<span class="bs-word" style="background: rgba(255,90,5,0.48); color:#fff;">${c.origWord}</span>${c.origSuffix}</div>
            <div class="bs-line-trans" style="font-size: 17.5px;">${c.trans}</div>
          </div>
        </div>
        <div class="bs-word-card" style="left: 226px; bottom: 204px; position: fixed; width: 300px;">
          <div class="bs-wc-head">
            <span class="bs-wc-word">${c.wordCard.word}</span>
            <button type="button" class="bs-wc-close" aria-label="Close">×</button>
          </div>
          <div class="bs-wc-body">${c.wordCard.body}</div>
          <div class="bs-wc-foot">
            <span>${c.wordCard.footLeft}</span>
            <span>${c.wordCard.footRight}</span>
          </div>
        </div>\`;
      shadow.appendChild(root);

      const sbHost = document.createElement('div');
      sbHost.id = 'butea-sub-sidebar-host';
      sbHost.style.position = 'absolute';
      sbHost.style.width = '340px';
      document.querySelector('#sb-mount').appendChild(sbHost);
      const sbShadow = sbHost.attachShadow({ mode: 'open' });
      const s2 = document.createElement('style');
      s2.textContent = ${JSON.stringify(OVERLAY_CSS)};
      sbShadow.appendChild(s2);
      const sbRoot = document.createElement('div');
      sbRoot.className = 'bs-sidebar';
      sbRoot.innerHTML = \`
        <div class="bs-sb-head">
          <div class="bs-sb-row">
            <div class="bs-sb-title-wrap">
              <div class="bs-sb-title"><span class="bs-sb-dot live"></span><span>${c.title}</span></div>
              <div class="bs-sb-meta">${c.labels.cueMeta}</div>
            </div>
            <button type="button" class="bs-wc-close">×</button>
          </div>
          <div class="bs-sb-row">
            <div class="bs-sb-seg">
              <button type="button" class="on">${c.labels.modeBilingual}</button>
              <button type="button">${c.labels.modeTrans}</button>
              <button type="button">${c.labels.modeOrig}</button>
            </div>
            <div class="bs-sb-actions">
              <button type="button" class="bs-sb-chip">MD</button>
              <button type="button" class="bs-sb-chip">SRT</button>
              <button type="button" class="bs-sb-chip bs-sb-icon-btn" aria-label="Settings">${GEAR_SVG(14)}</button>
            </div>
          </div>
          <input class="bs-sb-search" type="text" placeholder="${c.labels.search}" />
        </div>
        <div class="bs-sb-list">${itemsMarkup}</div>\`;
      sbShadow.appendChild(sbRoot);
    </script>
  </body></html>`;
}

function buildPodcastPageHtml(set, sidepanelImgUrl) {
  const p = set.podcast;
  const bars = Array.from({ length: 42 }, (_, i) => {
    const h = 16 + Math.round(Math.abs(Math.sin(i * 0.62) * 0.7 + Math.cos(i * 0.27) * 0.3) * 34);
    const active = i / 42 <= p.pct / 100;
    return `<i style="height:${h}px;background:${active ? '#FF5A05' : '#D9D3C7'}"></i>`;
  }).join('');

  return `<!doctype html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; }
    html, body { margin: 0; width: ${VIEW_W}px; height: ${VIEW_H}px; overflow: hidden; background: #FAF8F5; color: #202426; font-family: ${FONT}; -webkit-font-smoothing: antialiased; }
    .layout { display: flex; width: 100%; height: 100%; }
    .left { flex: 1; padding: 38px 44px; display: flex; flex-direction: column; justify-content: center; background: linear-gradient(180deg, #FBF9F6 0%, #F3F0EA 100%); }
    .show-row { display: flex; gap: 26px; align-items: center; margin-bottom: 30px; }
    .cover { width: 176px; height: 176px; border-radius: 18px; overflow: hidden; flex: none; box-shadow: 0 18px 36px rgba(32,36,38,.16); }
    .cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
    .eyebrow { font-size: 12.5px; font-weight: 700; text-transform: uppercase; letter-spacing: .08em; color: #FF5A05; margin-bottom: 8px; }
    .ep-title { font-size: 31px; line-height: 1.18; font-weight: 700; letter-spacing: -.02em; margin: 0 0 12px; }
    .ep-sum { font-size: 14.5px; line-height: 1.6; color: #57534E; margin: 0; max-width: 440px; }
    .player-card { background: #FFFFFF; border: 1px solid #E2DDD3; border-radius: 16px; padding: 20px 22px; box-shadow: 0 10px 28px rgba(32,36,38,.06); }
    .wave { display: flex; align-items: center; gap: 6px; height: 54px; margin-bottom: 16px; }
    .wave i { flex: 1; border-radius: 3px; display: block; }
    .controls { display: flex; align-items: center; justify-content: space-between; }
    .play-wrap { display: flex; align-items: center; gap: 14px; }
    .play-btn { width: 46px; height: 46px; border-radius: 50%; background: #202426; color: #fff; display: grid; place-items: center; }
    .time { font-size: 13px; color: #6E6A63; font-variant-numeric: tabular-nums; }
    .speed { font-size: 12px; font-weight: 600; padding: 5px 10px; border-radius: 999px; background: #F3F0EA; color: #202426; }
    .side { width: 360px; height: 100%; border-left: 1px solid #DAD4C8; flex: none; background: #F3F0EA; }
    .side img { width: 100%; height: 100%; display: block; }
  </style></head><body>
    <div class="layout">
      <div class="left">
        <div class="show-row">
          <div class="cover"><img src="${ORIGIN}/scenes/podcast-cover.png" alt="" /></div>
          <div>
            <div class="eyebrow">${p.show}</div>
            <h1 class="ep-title">${p.episode}</h1>
            <p class="ep-sum">${p.summary}</p>
          </div>
        </div>
        <div class="player-card">
          <div class="wave">${bars}</div>
          <div class="controls">
            <div class="play-wrap">
              <div class="play-btn">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4.5" height="16" rx="1"/><rect x="13.5" y="4" width="4.5" height="16" rx="1"/></svg>
              </div>
              <span class="time">${p.elapsed} / ${p.total}</span>
            </div>
            <span class="speed">1.0×</span>
          </div>
        </div>
      </div>
      <div class="side"><img src="${sidepanelImgUrl}" alt="" /></div>
    </div>
  </body></html>`;
}

/* ---------------- Real built page captures ---------------- */
async function captureSettings(set) {
  const today = todayKey();
  const tab = await openTab({
    ...WEB,
    shot: {
      navLang: set.navLang,
      version: MANIFEST.version,
      extBase: `${ORIGIN}/`,
      settings: makeSettings(set),
      usage: { [today]: { cost: 0.0864, calls: 38, inTok: 12400, outTok: 9800 } },
      lastUsed: {
        provider: set.provider,
        model: set.model,
        label: set.modelLabel,
        used: 'primary',
        ms: 340,
        at: Date.now() - 42000,
      },
    },
  });
  await tab.goto(`${ORIGIN}/options.html`);
  await tab.until('!!document.querySelector(".hero-lang-pill")', 'options hero');
  await tab.eval('document.querySelector("button.primary-btn")?.click()');
  await tab.until('document.querySelector(".pill.ok") !== null', 'connected badge');
  await tab.until('!document.querySelector(".toast")', 'toast dismiss', 5000);
  await wait(150);
  const png = await tab.capture();
  await tab.close();
  return png;
}

async function capturePopup(set) {
  const tab = await openTab({
    w: 356,
    h: 560,
    s: 1,
    shot: {
      navLang: set.navLang,
      version: MANIFEST.version,
      extBase: `${ORIGIN}/`,
      tabUrl: 'https://www.netflix.com/watch/evening-cafe',
      tabTitle: set.cinema.title,
      settings: makeSettings(set, { blurTranslation: true }),
      asrSession: { state: 'idle', segments: [], provider: 'deepgram', asrCostCny: 0, mtCostCny: 0, durationSec: 0 },
      tabStatus: {
        platform: 'netflix',
        displayMode: 'bilingual',
        strategy: set.popup.strategy,
        hasNativeTarget: true,
        totalCues: set.popup.totalCues,
        translatedCount: 0,
        cachedCount: 0,
        costCny: 0,
        modelLabel: set.modelLabel,
        statusText: set.popup.statusText,
      },
    },
  });
  await tab.goto(`${ORIGIN}/popup.html`);
  await tab.until('!!document.querySelector(".popup-shell")', 'popup shell');
  const h = await tab.eval('Math.ceil(document.querySelector(".popup-shell").getBoundingClientRect().height)');
  await tab.size(356, h);
  await wait(200);
  const png = await tab.capture();
  await tab.close();
  return { png, w: 356, h };
}

async function captureSidePanel(set) {
  const p = set.podcast;
  const tab = await openTab({
    w: 360,
    h: VIEW_H,
    s: 1,
    shot: {
      navLang: set.navLang,
      version: MANIFEST.version,
      extBase: `${ORIGIN}/`,
      tabUrl: 'https://podcasts.example/modern-design-voices/ep-42',
      tabTitle: p.tabTitle,
      settings: makeSettings(set),
      wordLookup: p.wordLookup,
      asrSession: {
        state: 'capturing',
        mode: 'preload',
        provider: 'deepgram',
        tabId: 1,
        tabTitle: p.tabTitle,
        tabUrl: 'https://podcasts.example/modern-design-voices/ep-42',
        segments: p.segments,
        activeIndex: p.activeIndex,
        interimText: '',
        interimTranslation: '',
        asrCostCny: 0.14,
        mtCostCny: 0.036,
        durationSec: 1122,
        audioActive: true,
      },
    },
  });
  await tab.goto(`${ORIGIN}/sidepanel.html`);
  await tab.until('document.querySelectorAll(".sp-seg").length >= 5', 'sidepanel segments');
  await tab.eval(`(() => {
    const word = [...document.querySelectorAll('.sp-word')].find(el => el.textContent.trim().toLowerCase() === ${JSON.stringify(p.clickWord.toLowerCase())});
    if (word) word.click();
  })()`);
  await tab.until('!!document.querySelector(".sp-lookup-foot")', 'word lookup card');
  await wait(200);
  const png = await tab.capture();
  await tab.close();
  return png;
}

/* ---------------- Butea Studio frame composition ---------------- */
function composeHtml({ caption, label, view, popup, toolbarIcon }) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; }
  html, body { margin: 0; width: 1280px; height: 800px; overflow: hidden; background: #F3F0EA; color: #202426;
    font-family: ${FONT}; -webkit-font-smoothing: antialiased; }
  .cap { position: absolute; left: 80px; top: 0; height: 112px; display: flex; align-items: center; gap: 18px;
    font-size: 36px; font-weight: 700; letter-spacing: -.015em; max-width: 900px; }
  .cap::before { content: ""; width: 6px; height: 36px; border-radius: 3px; background: #FF5A05; flex: none; }
  .brand { position: absolute; right: 80px; top: 0; height: 112px; display: flex; align-items: center; gap: 10px;
    font-size: 19px; font-weight: 650; }
  .brand img { width: 30px; height: 30px; border-radius: 7px; }
  .win { position: absolute; left: 80px; top: 112px; width: ${VIEW_W}px; border-radius: 12px; overflow: hidden;
    background: #fff; box-shadow: 0 0 0 1px rgba(32,36,38,.10), 0 22px 54px rgba(32,36,38,.16), 0 4px 12px rgba(32,36,38,.06); }
  .bar { height: ${BAR_H}px; background: #E9E4DA; border-bottom: 1px solid #DAD4C8; display: flex; align-items: center; padding: 0 14px; }
  .dots { display: flex; gap: 7px; width: 200px; }
  .dots i { width: 11px; height: 11px; border-radius: 50%; background: #CFC8BB; }
  .addr { flex: 1; display: flex; justify-content: center; }
  .addr span { min-width: 380px; height: 24px; line-height: 24px; padding: 0 16px; border-radius: 12px; background: #F6F3EE;
    color: #6E6A63; font-size: 12.5px; text-align: center; }
  .tools { width: 200px; display: flex; justify-content: flex-end; }
  .tools img { width: 22px; height: 22px; border-radius: 5px; }
  .tools .on { box-shadow: 0 0 0 5px #D9D2C5; background: #D9D2C5; }
  .view { position: relative; width: ${VIEW_W}px; height: ${VIEW_H}px; overflow: hidden; }
  .view > img.page { display: block; width: ${VIEW_W}px; height: ${VIEW_H}px; }
  .popup { position: absolute; top: 8px; right: 12px; border-radius: 12px; overflow: hidden; line-height: 0;
    box-shadow: 0 0 0 1px rgba(32,36,38,.14), 0 16px 40px rgba(32,36,38,.32); }
</style></head><body>
  <div class="cap">${caption}</div>
  <div class="brand"><img src="${ICON}" alt="">TransReel</div>
  <div class="win">
    <div class="bar"><div class="dots"><i></i><i></i><i></i></div>
      <div class="addr"><span>${label}</span></div>
      <div class="tools">${toolbarIcon ? `<img src="${ICON}" alt=""${popup ? ' class="on"' : ''}>` : ''}</div></div>
    <div class="view"><img class="page" src="${view}" alt="">
      ${popup ? `<div class="popup"><img src="${popup.url}" width="${popup.w}" height="${popup.h}" alt=""></div>` : ''}</div>
  </div>
</body></html>`;
}

function promoHtml() {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  html, body { margin: 0; width: 440px; height: 280px; overflow: hidden; background: #F3F0EA; color: #202426;
    font-family: ${FONT}; -webkit-font-smoothing: antialiased; }
  .box { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 24px; text-align: center; }
  .row { display: flex; align-items: center; gap: 16px; }
  .row img { width: 76px; height: 76px; border-radius: 18px; box-shadow: 0 8px 20px rgba(32,36,38,.16); }
  .name { font-size: 46px; font-weight: 700; letter-spacing: -.025em; }
  .rule { width: 44px; height: 4px; border-radius: 2px; background: #FF5A05; margin: 20px 0 15px; }
  .tag { font-size: 17px; color: #4A4E50; font-weight: 500; }
</style></head><body><div class="box">
  <div class="row"><img src="${ICON}" alt=""><div class="name">TransReel</div></div>
  <div class="rule"></div>
  <div class="tag">Bilingual subtitles for video &amp; podcasts</div>
</div></body></html>`;
}

function marqueeHtml(previewUrl) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  * { box-sizing: border-box; }
  html, body { margin: 0; width: 1400px; height: 560px; overflow: hidden; background: #F3F0EA; color: #202426;
    font-family: ${FONT}; -webkit-font-smoothing: antialiased; }
  .wrap { width: 100%; height: 100%; padding: 56px 68px; display: flex; align-items: center; justify-content: space-between; gap: 48px; }
  .left { flex: 0 0 510px; }
  .brand { display: flex; align-items: center; gap: 16px; margin-bottom: 18px; }
  .brand img { width: 64px; height: 64px; border-radius: 16px; box-shadow: 0 10px 24px rgba(32,36,38,.16); }
  .brand span { font-size: 48px; font-weight: 750; letter-spacing: -.03em; }
  .rule { width: 52px; height: 5px; border-radius: 3px; background: #FF5A05; margin-bottom: 20px; }
  h1 { margin: 0 0 16px; font-size: 32px; line-height: 1.24; font-weight: 700; letter-spacing: -.02em; }
  p { margin: 0 0 26px; font-size: 17px; line-height: 1.55; color: #57534E; }
  .badges { display: flex; flex-wrap: wrap; gap: 10px; }
  .badge { font-size: 13.5px; font-weight: 600; padding: 8px 14px; border-radius: 999px; background: #FFFFFF; border: 1px solid #DFD9CE; color: #202426; box-shadow: 0 2px 6px rgba(32,36,38,.05); }
  .badge b { color: #FF5A05; }
  .right { flex: 1; display: flex; justify-content: flex-end; }
  .card { width: 690px; border-radius: 14px; overflow: hidden; border: 1px solid rgba(32,36,38,.12); box-shadow: 0 26px 56px rgba(32,36,38,.20), 0 6px 14px rgba(32,36,38,.08); background: #0c0e11; }
  .card img { width: 100%; display: block; }
</style></head><body>
  <div class="wrap">
    <div class="left">
      <div class="brand"><img src="${ICON}" alt=""><span>TransReel</span></div>
      <div class="rule"></div>
      <h1>AI bilingual subtitles for videos &amp; web podcasts.</h1>
      <p>Watch YouTube, Netflix, and X with synchronized dual captions, instant word lookup, docked transcripts, and live speech-to-text — powered by official tracks or your own keys.</p>
      <div class="badges">
        <span class="badge"><b>$0</b> Official Dual</span>
        <span class="badge">BYOK &amp; Local AI</span>
        <span class="badge">Live Podcast ASR</span>
      </div>
    </div>
    <div class="right">
      <div class="card"><img src="${previewUrl}" alt="" /></div>
    </div>
  </div>
</body></html>`;
}

let renderSeq = 0;
async function renderHtmlPage(html, w, h, format = 'png', quality) {
  const tab = await openTab({ w, h, s: 1 });
  await tab.goto(put(`scene-${++renderSeq}.html`, html, MIME['.html']));
  await tab.eval('Promise.all([...document.images].map((i) => i.complete ? 1 : i.decode().catch(() => 1))).then(() => 1)');
  await wait(160);
  const buf = await tab.capture(format, quality);
  await tab.close();
  return buf;
}

async function renderJpeg(html, w, h, outName) {
  const buf = await renderHtmlPage(html, w, h, 'jpeg', 92);
  fs.writeFileSync(path.join(OUT, outName), buf);
  console.log(`wrote store/screenshots/${outName} (${Math.round(buf.length / 1024)} KB)`);
}

async function makeSet(key) {
  const set = SETS[key];
  const cap = set.captions;
  const img = (name, buf) => put(`${key}-${name}.png`, buf, MIME['.png']);
  const frame = (caption, label, view, extra = {}) => composeHtml({ caption, label, view, ...extra });

  const keynotePng = await renderHtmlPage(buildKeynoteHtml(set), VIEW_W, VIEW_H, 'png');
  await renderJpeg(frame(cap.bilingual, set.hosts.video, img('keynote', keynotePng), { toolbarIcon: true }), 1280, 800, `${key}-1-bilingual.jpg`);

  const sidebarPng = await renderHtmlPage(buildSidebarLookupHtml(set), VIEW_W, VIEW_H, 'png');
  await renderJpeg(frame(cap.sidebar, set.hosts.cinema, img('sidebar', sidebarPng), { toolbarIcon: true }), 1280, 800, `${key}-2-sidebar-lookup.jpg`);

  const spPng = await captureSidePanel(set);
  const podcastPng = await renderHtmlPage(buildPodcastPageHtml(set, img('sidepanel', spPng)), VIEW_W, VIEW_H, 'png');
  await renderJpeg(frame(cap.podcast, set.hosts.podcast, img('podcast', podcastPng), { toolbarIcon: true }), 1280, 800, `${key}-3-podcast-sidepanel.jpg`);

  const blurPng = await renderHtmlPage(buildBlurListeningHtml(set), VIEW_W, VIEW_H, 'png');
  const popup = await capturePopup(set);
  await renderJpeg(
    frame(cap.popup, set.hosts.cinema, img('blur', blurPng), {
      toolbarIcon: true,
      popup: { url: img('popup', popup.png), w: popup.w, h: popup.h },
    }),
    1280,
    800,
    `${key}-4-popup-listening.jpg`,
  );

  const settingsPng = await captureSettings(set);
  await renderJpeg(frame(cap.settings, set.hosts.settings, img('settings', settingsPng)), 1280, 800, `${key}-5-settings.jpg`);

  return keynotePng;
}

const want = process.argv.slice(2);
const on = (k) => !want.length || want.includes(k);
fs.mkdirSync(OUT, { recursive: true });

try {
  let marqueePreviewPng = null;
  if (on('en')) marqueePreviewPng = await makeSet('en');
  if (on('zh')) await makeSet('zh');
  if (on('promo')) await renderJpeg(promoHtml(), 440, 280, 'promo-440x280.jpg');
  if (on('marquee')) {
    if (!marqueePreviewPng) {
      marqueePreviewPng = await renderHtmlPage(buildKeynoteHtml(SETS.en), VIEW_W, VIEW_H, 'png');
    }
    const url = put('marquee-preview.png', marqueePreviewPng, MIME['.png']);
    await renderJpeg(marqueeHtml(url), 1400, 560, 'marquee-1400x560.jpg');
  }
} finally {
  try {
    ws.close();
  } catch {
    /* ignore */
  }
  server.close();
  cleanup();
}
process.exit(0);
