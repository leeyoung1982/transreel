import {
  MSG_SOURCE_ISOLATED,
  MSG_SOURCE_MAIN,
  type MainWorldMessage,
  type NfDiagSummary,
} from '@/types/messages';
import type { TrackInfo } from '@/types/subtitle';
import {
  findManifestObjects,
  injectSubtitleProfiles,
} from '@/core/parsers/netflix-manifest';

interface NfVideoPlayer {
  getAllPlayerSessionIds?: () => string[];
  getVideoPlayerBySessionId?: (id: string) => {
    seek?: (ms: number) => void;
    pause?: () => void;
    play?: () => void;
    getCurrentTime?: () => number;
    getPaused?: () => boolean;
    getDuration?: () => number;
  };
}

function getCadmiumPlayer() {
  try {
    const nf = (window as unknown as {
      netflix?: {
        appContext?: {
          state?: {
            playerApp?: {
              getAPI?: () => { videoPlayer?: NfVideoPlayer };
            };
          };
        };
      };
    }).netflix;
    const vp = nf?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer;
    const ids = vp?.getAllPlayerSessionIds?.() || [];
    const watchId = ids.find((id) => id.startsWith('watch-')) || ids[0];
    return watchId ? vp?.getVideoPlayerBySessionId?.(watchId) || null : null;
  } catch {
    return null;
  }
}

export default defineContentScript({
  matches: ['*://*.netflix.com/*'],
  runAt: 'document_start',
  world: 'MAIN',
  main() {
    const win = window as unknown as Record<string, unknown>;
    if (win.__buteaSubNfMainInstalled) return;
    win.__buteaSubNfMainInstalled = true;

    const diag: NfDiagSummary = {
      parseHits: 0,
      jsonHits: 0,
      manifestsFound: 0,
      lastTrackCount: 0,
      lastLangs: [],
      lastKeys: [],
    };
    win.__buteaSubNfDiag = diag;

    const capturedManifests = new Map<string, TrackInfo[]>();
    let lastCaptured: { movieId: string; tracks: TrackInfo[] } | null = null;

    const postManifest = (movieId: string, tracks: TrackInfo[]) => {
      const msg: MainWorldMessage = {
        source: MSG_SOURCE_MAIN,
        type: 'NF_MANIFEST_CAPTURED',
        movieId,
        tracks,
        diag: { ...diag },
      };
      window.postMessage(msg, '*');
    };

    const postDiag = () => {
      const msg: MainWorldMessage = {
        source: MSG_SOURCE_MAIN,
        type: 'NF_DIAG',
        diag: { ...diag },
      };
      window.postMessage(msg, '*');
    };

    const inspectParsedObject = (result: unknown, source: 'parse' | 'json') => {
      if (source === 'parse') diag.parseHits++;
      else diag.jsonHits++;

      const found: Array<{ movieId: string; tracks: TrackInfo[] }> = [];
      findManifestObjects(result, found);
      if (!found.length) return;

      for (const item of found) {
        diag.manifestsFound++;
        diag.lastTrackCount = item.tracks.length;
        diag.lastLangs = Array.from(new Set(item.tracks.map((t) => t.lang))).slice(0, 12);
        if (result && typeof result === 'object') {
          diag.lastKeys = Object.keys(result as Record<string, unknown>).slice(0, 8);
        }
        if (item.movieId) capturedManifests.set(item.movieId, item.tracks);
        lastCaptured = item;
        postManifest(item.movieId, item.tracks);
      }
    };

    const origStringify = JSON.stringify;
    JSON.stringify = function (
      this: unknown,
      value: unknown,
      replacer?: ((this: unknown, key: string, value: unknown) => unknown) | (number | string)[] | null,
      space?: string | number,
    ) {
      if (value && typeof value === 'object') {
        try {
          injectSubtitleProfiles(value);
        } catch {
          /* never disrupt Netflix requests */
        }
      }
      return origStringify.call(this, value, replacer as never, space);
    } as typeof JSON.stringify;

    const origParse = JSON.parse;
    JSON.parse = function (
      text: string,
      reviver?: (this: unknown, key: string, value: unknown) => unknown,
    ) {
      const result = origParse.call(this, text, reviver);
      if (
        typeof text === 'string' &&
        (text.includes('timedtexttracks') || text.includes('ttDownloadables'))
      ) {
        try {
          inspectParsedObject(result, 'parse');
        } catch {
          /* never disrupt Netflix player parsing */
        }
      }
      return result;
    };

    // Hook Fetch Response.prototype.json / text for payloads that bypass window.JSON.parse
    const origRespJson = Response.prototype.json;
    Response.prototype.json = async function (this: Response) {
      const result = await origRespJson.call(this);
      try {
        if (result && typeof result === 'object') {
          const rec = result as Record<string, unknown>;
          const hint =
            'timedtexttracks' in rec ||
            'result' in rec ||
            (this.url && /manifest|metadata|license/i.test(this.url));
          if (hint) inspectParsedObject(result, 'json');
        }
      } catch {
        /* never disrupt host page responses */
      }
      return result;
    };

    const origRespText = Response.prototype.text;
    Response.prototype.text = async function (this: Response) {
      const text = await origRespText.call(this);
      try {
        if (
          typeof text === 'string' &&
          (text.includes('timedtexttracks') || text.includes('ttDownloadables'))
        ) {
          inspectParsedObject(origParse.call(JSON, text), 'json');
        }
      } catch {
        /* ignore non-JSON text */
      }
      return text;
    };

    window.addEventListener('message', (event: MessageEvent) => {
      if (event.source !== window || !event.data || event.data.source !== MSG_SOURCE_ISOLATED) return;
      const msg = event.data as {
        type: string;
        ms?: number;
        requestId?: string;
      };

      if (msg.type === 'NF_REQUEST_MANIFEST') {
        let replayed = false;
        for (const [movieId, tracks] of capturedManifests.entries()) {
          postManifest(movieId, tracks);
          replayed = true;
        }
        if (lastCaptured && !lastCaptured.movieId) {
          postManifest('', lastCaptured.tracks);
          replayed = true;
        }
        if (!replayed) postDiag();
        return;
      }

      const player = getCadmiumPlayer();
      const video =
        (document.querySelector('.watch-video video') as HTMLVideoElement | null) ||
        document.querySelector('video');

      if (msg.type === 'NF_SEEK_MS' && typeof msg.ms === 'number') {
        if (player?.seek) player.seek(msg.ms);
        else if (video) video.currentTime = msg.ms / 1000;
      } else if (msg.type === 'NF_PAUSE') {
        if (player?.pause) player.pause();
        else video?.pause();
      } else if (msg.type === 'NF_PLAY') {
        if (player?.play) player.play();
        else void video?.play?.();
      } else if (msg.type === 'NF_GET_TIME' && msg.requestId) {
        const currentTimeMs = player?.getCurrentTime
          ? player.getCurrentTime()
          : (video?.currentTime || 0) * 1000;
        const paused = player?.getPaused ? player.getPaused() : Boolean(video?.paused);
        const durationMs = player?.getDuration
          ? player.getDuration()
          : (video?.duration || 0) * 1000;
        const stateMsg: MainWorldMessage = {
          source: MSG_SOURCE_MAIN,
          type: 'NF_PLAYER_STATE',
          requestId: msg.requestId,
          currentTimeMs,
          paused,
          durationMs,
        };
        window.postMessage(stateMsg, '*');
      }
    });
  },
});
