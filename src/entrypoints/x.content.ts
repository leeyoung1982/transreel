import type { TabCommand, TabCommandResponse } from '@/types/messages';
import { getSettings, SETTINGS_KEY } from '@/core/storage/settings';
import { XAdapter } from '@/adapters/x';
import { isExtensionContextValid } from '@/adapters/transport';
import { mountPlayerUi } from '@/ui/mount-player-ui';

export default defineContentScript({
  matches: [
    '*://x.com/*',
    '*://*.x.com/*',
    '*://twitter.com/*',
    '*://*.twitter.com/*',
  ],
  runAt: 'document_idle',
  async main(ctx) {
    if (!isExtensionContextValid()) return;
    const settings = await getSettings();
    if (!isExtensionContextValid()) return;
    const adapter = new XAdapter(settings);
    adapter.start();
    const ui = mountPlayerUi(adapter.controller, () => adapter.getAnchorElement());
    adapter.setOnAnchorChange(() => ui.reanchor());

    const onStorage = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && changes[SETTINGS_KEY]) {
        void adapter.refreshSettings();
      }
    };
    chrome.storage.onChanged.addListener(onStorage);

    const onMessage = (
      msg: TabCommand,
      _sender: chrome.runtime.MessageSender,
      sendResponse: (res: TabCommandResponse) => void,
    ) => {
      if (!msg || typeof msg !== 'object' || !('type' in msg)) return false;
      switch (msg.type) {
        case 'get-status':
          sendResponse({ ok: true, status: adapter.getStatus() });
          return false;
        case 'get-transcript': {
          const s = adapter.controller.getSnapshot();
          if (!s.mediaId && !s.cues.length && !s.canTranscribeMedia) {
            sendResponse({ ok: true, transcript: null });
          } else {
            sendResponse({
              ok: true,
              transcript: {
                platform: s.platform,
                mediaId: s.mediaId,
                title: s.title,
                strategy: s.strategy,
                hasNativeTarget: s.hasNativeTarget,
                displayMode: s.displayMode,
                activeCueIndex: s.activeCueIndex,
                cues: s.cues,
                canTranscribeMedia: s.canTranscribeMedia,
                transcribingMedia: s.transcribingMedia,
              },
            });
          }
          return false;
        }
        case 'seek-cue':
          adapter.controller.seekToCue(msg.index);
          sendResponse({ ok: true, status: adapter.getStatus() });
          return false;
        case 'close-inpage-sidebar':
          adapter.controller.setSidebarOpen(false);
          sendResponse({ ok: true, status: adapter.getStatus() });
          return false;
        case 'set-display-mode':
          adapter.setDisplayMode(msg.mode);
          sendResponse({ ok: true, status: adapter.getStatus() });
          return false;
        case 'toggle-sidebar':
          adapter.toggleSidebar();
          sendResponse({ ok: true, status: adapter.getStatus() });
          return false;
        case 'toggle-autopause':
          adapter.toggleAutoPause();
          sendResponse({ ok: true, status: adapter.getStatus() });
          return false;
        case 'toggle-enabled':
          adapter.controller.toggleEnabled();
          sendResponse({ ok: true, status: adapter.getStatus() });
          return false;
        case 'set-strategy':
          void adapter.setStrategy(msg.strategy).then(() => {
            sendResponse({ ok: true, status: adapter.getStatus() });
          });
          return true;
        case 'live-asr-overlay':
          adapter.setLiveAsr(msg.payload);
          sendResponse({ ok: true, status: adapter.getStatus() });
          return false;
        case 'trigger-media-asr':
          void adapter.transcribeActiveMedia();
          sendResponse({ ok: true, status: adapter.getStatus() });
          return false;
      }
      return false;
    };
    chrome.runtime.onMessage.addListener(onMessage);

    let disposed = false;
    let watchTimer: number | null = null;
    const teardown = () => {
      if (disposed) return;
      disposed = true;
      if (watchTimer !== null) {
        window.clearInterval(watchTimer);
        watchTimer = null;
      }
      try {
        chrome.storage.onChanged.removeListener(onStorage);
      } catch {
        /* context already invalidated */
      }
      try {
        chrome.runtime.onMessage.removeListener(onMessage);
      } catch {
        /* context already invalidated */
      }
      ui.dispose();
      adapter.dispose();
    };
    ctx.onInvalidated(teardown);
    watchTimer = window.setInterval(() => {
      if (!isExtensionContextValid()) teardown();
    }, 1000);
  },
});
