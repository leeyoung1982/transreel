// chrome.* stand-in for store screenshot generation, injected before page scripts run.
// Answers runtime, storage, tabs, and port calls from window.__SHOT so real built pages
// (options.html, popup.html, sidepanel.html) render authentically with zero network calls.
(() => {
  const SHOT = window.__SHOT || {};
  const navLang = SHOT.navLang || 'en-US';
  Object.defineProperty(navigator, 'language', { get: () => navLang, configurable: true });
  Object.defineProperty(navigator, 'languages', { get: () => [navLang], configurable: true });

  const mem = {
    butea_sub_settings: JSON.parse(JSON.stringify(SHOT.settings || {})),
  };
  if (SHOT.store) Object.assign(mem, JSON.parse(JSON.stringify(SHOT.store)));

  const onRuntimeMsg = new Set();
  const onStorageChange = new Set();

  function makePort(info) {
    let listener = null;
    return {
      name: info?.name || '',
      onMessage: {
        addListener(fn) {
          listener = fn;
        },
        removeListener() {
          listener = null;
        },
      },
      onDisconnect: { addListener() {}, removeListener() {} },
      disconnect() {},
      postMessage(msg) {
        if (!msg || !listener) return;
        if (info?.name === 'butea-sub-word' && msg.type === 'lookup') {
          const wl = SHOT.wordLookup || {
            text: 'In context: meaning derived from the surrounding line.',
            modelLabel: 'OpenAI · gpt-5-mini',
            cost: 0.0002,
          };
          setTimeout(() => listener && listener({ type: 'reset' }), 10);
          setTimeout(() => listener && listener({ type: 'delta', text: wl.text }), 30);
          setTimeout(
            () =>
              listener &&
              listener({
                type: 'done',
                used: 'primary',
                model: SHOT.settings?.model || 'gpt-5-mini',
                modelLabel: wl.modelLabel,
                provider: SHOT.settings?.provider || 'openai',
                ms: 340,
                cost: wl.cost,
                cached: false,
              }),
            60,
          );
        }
      },
    };
  }

  const getLocal = async (keys) => {
    if (!keys) return { ...mem };
    if (typeof keys === 'string') return { [keys]: mem[keys] };
    if (Array.isArray(keys)) {
      const out = {};
      for (const k of keys) out[k] = mem[k];
      return out;
    }
    return { ...keys, ...mem };
  };

  window.chrome = {
    i18n: {
      getUILanguage: () => navLang,
      getMessage: (k) => k,
    },
    runtime: {
      id: 'transreel-shots',
      connect: makePort,
      getURL: (p) => new URL(p.replace(/^\//, ''), SHOT.extBase || location.origin + '/').href,
      getManifest: () => ({ version: SHOT.version || '0.2.0' }),
      openOptionsPage() {},
      onMessage: {
        addListener(fn) {
          onRuntimeMsg.add(fn);
        },
        removeListener(fn) {
          onRuntimeMsg.delete(fn);
        },
      },
      sendMessage: async (msg) => {
        if (!msg || typeof msg !== 'object') return { ok: true };
        switch (msg.type) {
          case 'asr-get-session':
          case 'asr-stop':
          case 'asr-clear-session':
          case 'smart-asr-start':
            return { ok: true, session: SHOT.asrSession || { state: 'idle', segments: [] } };
          case 'get-usage':
            return {
              ok: true,
              usage: SHOT.usage || {},
              lastUsed: SHOT.lastUsed || null,
              lastError: null,
            };
          case 'get-diag-logs':
            return { ok: true, logs: [] };
          case 'probe-provider':
            return { ok: true, text: 'OK', provider: msg.profile?.provider || SHOT.settings?.provider };
          case 'probe-cloud-asr':
            return { ok: true, text: 'OK' };
          case 'probe-local-models':
            return { ok: true, models: [] };
          case 'probe-local-asr':
            return {
              ok: true,
              status: 'ok',
              model: 'whisper-large-v3-turbo',
              backend: 'faster-whisper',
              device: 'cuda',
            };
          default:
            return { ok: true };
        }
      },
    },
    storage: {
      local: {
        get: getLocal,
        set: async (obj) => {
          const changes = {};
          for (const [k, v] of Object.entries(obj || {})) {
            changes[k] = { oldValue: mem[k], newValue: v };
            mem[k] = v;
          }
          for (const fn of onStorageChange) fn(changes, 'local');
        },
        remove: async (key) => {
          const arr = Array.isArray(key) ? key : [key];
          for (const k of arr) delete mem[k];
        },
      },
      session: {
        get: async () => ({}),
        set: async () => {},
      },
      onChanged: {
        addListener(fn) {
          onStorageChange.add(fn);
        },
        removeListener(fn) {
          onStorageChange.delete(fn);
        },
      },
    },
    tabs: {
      query: async () => [
        {
          id: 1,
          windowId: 1,
          active: true,
          url: SHOT.tabUrl || 'https://www.youtube.com/watch?v=demo',
          title: SHOT.tabTitle || 'TransReel Demo',
        },
      ],
      sendMessage: async (_tabId, msg) => {
        if (msg?.type === 'get-status') return { ok: true, status: SHOT.tabStatus || null };
        if (msg?.type === 'get-transcript') return { ok: true, transcript: SHOT.tabTranscript || null };
        return { ok: true, status: SHOT.tabStatus || null };
      },
      onActivated: { addListener() {}, removeListener() {} },
      onUpdated: { addListener() {}, removeListener() {} },
      create: async () => ({}),
    },
    sidePanel: {
      open: async () => {},
    },
  };
})();
