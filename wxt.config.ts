import { defineConfig } from 'wxt';

/**
 * Chromium's strict UTF-8 validator (base::IsStringUTF8) rejects Unicode noncharacters
 * (U+FDD0..U+FDEF and U+*FFFE / U+*FFFF). Libraries such as fast-xml-parser embed
 * U+EFFFF in XML NameStartChar ranges, and Vite 8 / Rolldown emits it unescaped.
 */
function escapeChromiumNonCharacters(code: string): string {
  let out = '';
  for (let i = 0; i < code.length; i++) {
    const cp = code.codePointAt(i)!;
    const isNonChar = (cp >= 0xfdd0 && cp <= 0xfdef) || (cp & 0xfffe) === 0xfffe;
    if (isNonChar) {
      if (cp <= 0xffff) {
        out += `\\u${cp.toString(16).padStart(4, '0')}`;
      } else {
        const hi = code.charCodeAt(i);
        const lo = code.charCodeAt(i + 1);
        out += `\\u${hi.toString(16).padStart(4, '0')}\\u${lo.toString(16).padStart(4, '0')}`;
        i++;
      }
    } else if (cp > 0xffff) {
      out += code.slice(i, i + 2);
      i++;
    } else {
      out += code[i];
    }
  }
  return out;
}

const chromeUtf8SafePlugin = {
  name: 'chrome-utf8-safe',
  generateBundle(_options: unknown, bundle: Record<string, { type: string; code?: string }>) {
    for (const item of Object.values(bundle)) {
      if (item.type === 'chunk' && typeof item.code === 'string') {
        item.code = escapeChromiumNonCharacters(item.code);
      }
    }
  },
};

export default defineConfig({
  srcDir: 'src',
  outDir: 'dist',
  modules: ['@wxt-dev/module-react'],
  vite: () => ({
    plugins: [chromeUtf8SafePlugin],
  }),
  manifest: {
    default_locale: 'en',
    name: '__MSG_extName__',
    short_name: 'TransReel',
    version: '1.0.0',
    description: '__MSG_extDescription__',
    minimum_chrome_version: '116',
    permissions: ['activeTab', 'storage', 'tabs', 'tabCapture', 'offscreen', 'sidePanel', 'scripting'],
    host_permissions: [
      '*://*.youtube.com/*',
      '*://*.googlevideo.com/*',
      '*://*.netflix.com/*',
      '*://*.nflxvideo.net/*',
      '*://x.com/*',
      '*://*.x.com/*',
      '*://twitter.com/*',
      '*://*.twitter.com/*',
      '*://*.twimg.com/*',
      'https://api.openai.com/*',
      'https://api.deepseek.com/*',
      'https://generativelanguage.googleapis.com/*',
      'https://api.anthropic.com/*',
      'https://dashscope.aliyuncs.com/*',
      'https://maas.qianwenaiapi.com/*',
      'https://ap-southeast-1.maas.qwencloudapi.com/*',
      'https://api.deepgram.com/*',
      'https://api.assemblyai.com/*',
      'https://streaming.assemblyai.com/*',
      'https://stt-rt.soniox.com/*',
      'http://localhost/*',
      'http://127.0.0.1/*',
    ],
    optional_host_permissions: ['https://*/*', 'http://*/*'],
    web_accessible_resources: [
      {
        resources: ['icons/icon48.png', 'icons/icon128.png'],
        matches: [
          '*://*.youtube.com/*',
          '*://*.netflix.com/*',
          '*://x.com/*',
          '*://*.x.com/*',
          '*://twitter.com/*',
          '*://*.twitter.com/*',
        ],
      },
    ],
    icons: {
      16: 'icons/icon16.png',
      32: 'icons/icon32.png',
      48: 'icons/icon48.png',
      128: 'icons/icon128.png',
    },
    action: {
      default_title: 'TransReel',
      default_icon: {
        16: 'icons/icon16.png',
        32: 'icons/icon32.png',
        48: 'icons/icon48.png',
      },
    },
    commands: {
      'toggle-subtitles': {
        suggested_key: {
          default: 'Alt+S',
          mac: 'Ctrl+Shift+S',
        },
        description: '__MSG_cmdToggleSubtitles__',
      },
      'toggle-sidebar': {
        suggested_key: {
          default: 'Alt+B',
          mac: 'Ctrl+Shift+B',
        },
        description: '__MSG_cmdToggleSidebar__',
      },
    },
  },
});
