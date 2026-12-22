import type { OffscreenInbound, OffscreenOutbound } from '@/types/messages';
import { computeRms, downsampleFloat32, float32ToInt16Pcm } from '@/core/asr/audio';
import { buildAsrConnectionSpec, parseAsrServerMessage } from '@/core/asr/protocols';
import { setActiveUiLang, t } from '@/core/i18n';

const TARGET_SAMPLE_RATE = 16_000;
const CHUNK_SAMPLES = 2048; // ~128ms at 16kHz
const LEVEL_THROTTLE_MS = 250;

let audioCtx: AudioContext | null = null;
let mediaStream: MediaStream | null = null;
let sourceNode: MediaStreamAudioSourceNode | null = null;
let workletNode: AudioWorkletNode | null = null;
let ws: WebSocket | null = null;
let closeMessage = '';
let keepAliveMessage = '';
let keepAliveTimer: number | null = null;
let lastAudioSentAt = 0;
let running = false;
let startedAt = 0;
let lastLevelAt = 0;
let pendingSamples: Float32Array[] = [];
let pendingCount = 0;
let dgCommittedParts: string[] = [];
let dgCommitStartedAt = 0;

function emit(msg: OffscreenOutbound): void {
  void chrome.runtime.sendMessage(msg).catch(() => {});
}

function resetBuffer(): void {
  pendingSamples = [];
  pendingCount = 0;
}

function flushPcm(sampleRate: number): void {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const needRaw = Math.round((sampleRate / TARGET_SAMPLE_RATE) * CHUNK_SAMPLES);
  while (pendingCount >= needRaw) {
    const merged = new Float32Array(pendingCount);
    let offset = 0;
    for (const chunk of pendingSamples) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }
    const take = merged.subarray(0, needRaw);
    const rest = merged.subarray(needRaw);
    pendingSamples = rest.length ? [rest] : [];
    pendingCount = rest.length;

    const now = Date.now();
    if (now - lastLevelAt >= LEVEL_THROTTLE_MS) {
      lastLevelAt = now;
      const rms = computeRms(take);
      emit({ type: 'offscreen-asr-level', active: rms > 0.008, rms });
    }

    const resampled =
      sampleRate === TARGET_SAMPLE_RATE
        ? take
        : downsampleFloat32(take, sampleRate, TARGET_SAMPLE_RATE);
    const pcm16 = float32ToInt16Pcm(resampled);
    try {
      ws.send(pcm16.buffer);
      lastAudioSentAt = Date.now();
    } catch {
      /* socket closing */
    }
  }
}

function cleanup(): void {
  running = false;
  if (keepAliveTimer !== null) {
    window.clearInterval(keepAliveTimer);
    keepAliveTimer = null;
  }
  keepAliveMessage = '';
  lastAudioSentAt = 0;
  dgCommittedParts = [];
  dgCommitStartedAt = 0;
  resetBuffer();
  try {
    if (ws && ws.readyState === WebSocket.OPEN && closeMessage) {
      ws.send(closeMessage);
    }
  } catch {
    /* ignore */
  }
  try {
    ws?.close();
  } catch {
    /* ignore */
  }
  ws = null;
  closeMessage = '';

  try {
    workletNode?.disconnect();
  } catch {
    /* ignore */
  }
  try {
    sourceNode?.disconnect();
  } catch {
    /* ignore */
  }
  try {
    mediaStream?.getTracks().forEach((t) => t.stop());
  } catch {
    /* ignore */
  }
  try {
    void audioCtx?.close();
  } catch {
    /* ignore */
  }
  workletNode = null;
  sourceNode = null;
  mediaStream = null;
  audioCtx = null;
}

async function startCapture(msg: Extract<OffscreenInbound, { type: 'offscreen-asr-start' }>): Promise<void> {
  cleanup();
  if (msg.uiLocale) setActiveUiLang(msg.uiLocale);
  startedAt = Date.now();

  const spec = buildAsrConnectionSpec(msg.asr, msg.ephemeralToken);
  closeMessage = spec.closeMessage || '';
  keepAliveMessage = spec.keepAliveMessage || '';

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: 'tab',
        chromeMediaSourceId: msg.streamId,
      },
    } as MediaTrackConstraints,
    video: false,
  });
  mediaStream = stream;

  stream.getTracks().forEach((track) => {
    track.addEventListener('ended', () => {
      if (!running) return;
      cleanup();
      emit({ type: 'offscreen-asr-ended' });
    });
  });

  // Open WebSocket and await ready
  const socket = spec.protocols?.length
    ? new WebSocket(spec.url, spec.protocols)
    : new WebSocket(spec.url);
  socket.binaryType = 'arraybuffer';
  ws = socket;

  await new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error(t('errOffscreenWsTimeout')));
    }, 8_000);
    socket.onopen = () => {
      window.clearTimeout(timer);
      if (spec.initMessage) socket.send(spec.initMessage);
      resolve();
    };
    socket.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error(t('errOffscreenWsConnectFail', { provider: msg.asr.provider })));
    };
  });

  socket.onmessage = (event: MessageEvent) => {
    if (typeof event.data !== 'string') return;
    const parsed = parseAsrServerMessage(msg.asr.provider, event.data);
    if (!parsed) return;
    if (parsed.type === 'error') {
      emit({ type: 'offscreen-asr-error', message: parsed.message });
      return;
    }
    if (msg.asr.provider === 'deepgram') {
      if (parsed.isFinal) {
        if (dgCommittedParts.length === 0) dgCommitStartedAt = Date.now();
        dgCommittedParts.push(parsed.text);
        const combined = dgCommittedParts.join(' ').trim();
        const shouldFlush =
          Boolean(parsed.speechFinal) ||
          /[.!?。！？…]$/.test(combined) ||
          combined.length >= 75 ||
          (dgCommitStartedAt > 0 && Date.now() - dgCommitStartedAt >= 4_000);
        if (shouldFlush) {
          dgCommittedParts = [];
          dgCommitStartedAt = 0;
          emit({
            type: 'offscreen-asr-transcript',
            text: combined,
            isFinal: true,
            timestampMs: Math.max(0, Date.now() - startedAt),
          });
        } else {
          emit({
            type: 'offscreen-asr-transcript',
            text: combined,
            isFinal: false,
            timestampMs: Math.max(0, Date.now() - startedAt),
          });
        }
        return;
      }
      const preview = [...dgCommittedParts, parsed.text].join(' ').trim();
      emit({
        type: 'offscreen-asr-transcript',
        text: preview,
        isFinal: false,
        timestampMs: Math.max(0, Date.now() - startedAt),
      });
      return;
    }
    emit({
      type: 'offscreen-asr-transcript',
      text: parsed.text,
      isFinal: parsed.isFinal,
      timestampMs: Math.max(0, Date.now() - startedAt),
    });
  };

  socket.onclose = (ev: CloseEvent) => {
    if (!running) return;
    const code = ev.code;
    const reason = (ev.reason || '').trim();
    cleanup();
    if (code !== 1000 && code !== 1005) {
      emit({
        type: 'offscreen-asr-error',
        message: t('errOffscreenWsClosed', { code, reason: reason ? `: ${reason}` : '' }),
      });
      return;
    }
    emit({ type: 'offscreen-asr-ended' });
  };

  let ctx: AudioContext;
  try {
    ctx = new AudioContext({ sampleRate: TARGET_SAMPLE_RATE });
  } catch {
    ctx = new AudioContext();
  }
  audioCtx = ctx;
  const sampleRate = ctx.sampleRate;

  await ctx.audioWorklet.addModule(chrome.runtime.getURL('pcm-worklet.js'));
  sourceNode = ctx.createMediaStreamSource(stream);
  // Keep tab audio audible: tabCapture mutes playback unless routed back to destination
  sourceNode.connect(ctx.destination);

  workletNode = new AudioWorkletNode(ctx, 'pcm-processor');
  workletNode.port.onmessage = (ev: MessageEvent<Float32Array>) => {
    if (!running || !ev.data?.length) return;
    pendingSamples.push(ev.data);
    pendingCount += ev.data.length;
    flushPcm(sampleRate);
  };
  sourceNode.connect(workletNode);

  if (ctx.state === 'suspended') {
    await ctx.resume().catch(() => {});
  }
  running = true;
  lastAudioSentAt = Date.now();
  if (keepAliveMessage) {
    keepAliveTimer = window.setInterval(() => {
      if (!running || !ws || ws.readyState !== WebSocket.OPEN) return;
      if (Date.now() - lastAudioSentAt >= 4_000) {
        try {
          ws.send(keepAliveMessage);
        } catch {
          /* ignore */
        }
      }
    }, 5_000);
  }
  emit({ type: 'offscreen-asr-ready' });
}

chrome.runtime.onMessage.addListener((raw: OffscreenInbound, _sender, sendResponse) => {
  if (!raw || typeof raw !== 'object' || raw.target !== 'offscreen') return false;
  if (raw.type === 'offscreen-asr-start') {
    void (async () => {
      try {
        await startCapture(raw);
        sendResponse({ ok: true });
      } catch (e) {
        cleanup();
        const message = (e as Error)?.message || String(e);
        emit({ type: 'offscreen-asr-error', message });
        sendResponse({ ok: false, error: message });
      }
    })();
    return true;
  }
  if (raw.type === 'offscreen-asr-stop') {
    cleanup();
    sendResponse({ ok: true });
    return false;
  }
  return false;
});
