import { describe, expect, it } from 'vitest';
import { setActiveUiLang } from '@/core/i18n';
import {
  addCoveredRange,
  asrSegmentsToRawCues,
  buildAsrConnectionSpec,
  deriveAsrHealthUrl,
  deriveAsrHttpOrigin,
  estimateAsrCostCny,
  explainTabCaptureError,
  findNextCoveredStart,
  findResumeStartSec,
  formatAsrHudError,
  isCapturablePageUrl,
  isTimeCovered,
  parseAsrServerMessage,
  selectLiveOverlayCaption,
  shouldRestartAsrForSeek,
} from '@/core/asr/protocols';
import { createIdleLiveSession } from '@/types/asr';

describe('asr protocols', () => {
  it('builds Deepgram Nova-3 subprotocol spec with multi/zh language and keepAliveMessage', () => {
    const spec = buildAsrConnectionSpec({
      provider: 'deepgram',
      apiKey: 'dg-secret',
      wsUrl: '',
      language: 'auto',
      model: 'nova-3',
    });
    expect(spec.url).toContain('wss://api.deepgram.com/v1/listen');
    expect(spec.url).toContain('language=multi');
    expect(spec.url).toContain('encoding=linear16');
    expect(spec.protocols).toEqual(['token', 'dg-secret']);
    expect(spec.keepAliveMessage).toBe(JSON.stringify({ type: 'KeepAlive' }));

    const zhSpec = buildAsrConnectionSpec({
      provider: 'deepgram',
      apiKey: 'dg-secret',
      wsUrl: '',
      language: 'zh',
      model: 'nova-3',
    });
    expect(zhSpec.url).toContain('language=zh');
  });

  it('builds AssemblyAI v3 spec using ephemeral token and optional custom speech_model', () => {
    expect(() =>
      buildAsrConnectionSpec({
        provider: 'assemblyai',
        apiKey: 'aa-key',
        wsUrl: '',
        language: 'en',
        model: 'universal-streaming',
      }),
    ).toThrow();

    const spec = buildAsrConnectionSpec(
      {
        provider: 'assemblyai',
        apiKey: 'aa-key',
        wsUrl: '',
        language: 'en',
        model: 'universal-streaming',
      },
      'temp-tok-123',
    );
    expect(spec.url).toContain('token=temp-tok-123');
    expect(spec.url).not.toContain('speech_model=');
    expect(spec.protocols).toBeUndefined();

    const customSpec = buildAsrConnectionSpec(
      {
        provider: 'assemblyai',
        apiKey: 'aa-key',
        wsUrl: '',
        language: 'en',
        model: 'assemblyai-stt-3-7-realtime',
      },
      'temp-tok-123',
    );
    expect(customSpec.url).toContain('speech_model=assemblyai-stt-3-7-realtime');
  });

  it('builds Soniox and local-ws specs properly', () => {
    const soniox = buildAsrConnectionSpec({
      provider: 'soniox',
      apiKey: 'sx-key',
      wsUrl: '',
      language: 'en',
      model: 'stt-rt-preview',
    });
    expect(JSON.parse(soniox.initMessage!)).toMatchObject({
      api_key: 'sx-key',
      audio_format: 'pcm_s16le',
      language_hints: ['en'],
    });

    const local = buildAsrConnectionSpec({
      provider: 'local-ws',
      apiKey: '',
      wsUrl: 'ws://127.0.0.1:8082/ws',
      language: 'auto',
      model: 'whisper-local',
    });
    expect(local.url).toBe('ws://127.0.0.1:8082/ws');
    expect(JSON.parse(local.initMessage!)).toMatchObject({ type: 'start', sampleRate: 16000 });
  });

  it('parses transcript and error events across all 4 providers', () => {
    expect(
      parseAsrServerMessage(
        'deepgram',
        JSON.stringify({
          is_final: true,
          speech_final: false,
          channel: { alternatives: [{ transcript: 'Hello!' }] },
        }),
      ),
    ).toEqual({ type: 'transcript', text: 'Hello!', isFinal: true, speechFinal: false });

    expect(
      parseAsrServerMessage(
        'assemblyai',
        JSON.stringify({ type: 'Turn', transcript: 'Testing turn', end_of_turn: false }),
      ),
    ).toEqual({ type: 'transcript', text: 'Testing turn', isFinal: false });

    expect(
      parseAsrServerMessage(
        'soniox',
        JSON.stringify({
          tokens: [
            { text: 'Good ', is_final: true },
            { text: 'morning', is_final: true },
            { text: '<end>', is_final: true },
          ],
        }),
      ),
    ).toEqual({ type: 'transcript', text: 'Good morning', isFinal: true });

    expect(
      parseAsrServerMessage('local-ws', JSON.stringify({ type: 'final', text: '你好世界' })),
    ).toEqual({ type: 'transcript', text: '你好世界', isFinal: true });

    expect(
      parseAsrServerMessage('local-ws', JSON.stringify({ type: 'error', message: 'boom' })),
    ).toEqual({ type: 'error', message: 'boom' });
  });

  it('estimates ASR cost accurately (0 for local-ws)', () => {
    expect(estimateAsrCostCny('local-ws', 3600)).toBe(0);
    expect(estimateAsrCostCny('assemblyai', 3600)).toBeCloseTo(1.1, 4);
    expect(estimateAsrCostCny('deepgram', 1800)).toBeCloseTo(1.1, 4);
  });

  it('derives /health URL from ws/wss URLs and rejects invalid schemes', () => {
    expect(deriveAsrHealthUrl('ws://127.0.0.1:8082/ws')).toBe(
      'http://127.0.0.1:8082/health',
    );
    expect(deriveAsrHealthUrl('wss://asr.example.com/v1/stream?lang=en')).toBe(
      'https://asr.example.com/health',
    );
    expect(deriveAsrHealthUrl('http://127.0.0.1:8082/ws')).toBeNull();
    expect(deriveAsrHealthUrl('not a url')).toBeNull();
  });

  it('guards non-capturable URLs and translates tabCapture errors', () => {
    setActiveUiLang('zh-CN');
    expect(isCapturablePageUrl('https://podcasts.apple.com/us/podcast/acquired/id1050362250')).toBe(
      true,
    );
    expect(isCapturablePageUrl('http://localhost:3000/audio')).toBe(true);
    expect(isCapturablePageUrl('chrome://extensions')).toBe(false);
    expect(isCapturablePageUrl('chrome-extension://abc/options.html')).toBe(false);
    expect(isCapturablePageUrl('https://chromewebstore.google.com/detail/xyz')).toBe(false);
    expect(isCapturablePageUrl('https://chrome.google.com/webstore/detail/xyz')).toBe(false);
    expect(isCapturablePageUrl('')).toBe(false);

    expect(
      explainTabCaptureError(
        'Extension has not been invoked for the current page (see activeTab permission). Chrome pages cannot be captured.',
      ),
    ).toContain('尚未授权收音');
    expect(explainTabCaptureError('Chrome pages cannot be captured.')).toContain('内置页面');
    expect(explainTabCaptureError('Cannot capture a tab with an active stream.')).toContain(
      '已在收音中',
    );
    setActiveUiLang('en');
    expect(explainTabCaptureError('Chrome pages cannot be captured.')).toContain('built-in');
  });

  it('formats verbose ASR errors into concise low-key HUD notices in zh-CN and en', () => {
    setActiveUiLang('zh-CN');
    expect(
      formatAsrHudError('Failed to resolve media URL: ERROR: [twitter] 123: Temporary failure in name resolution'),
    ).toBe('网络波动，听写暂未连上');
    expect(formatAsrHudError('Connection timed out')).toBe('网络波动，听写暂未连上');
    expect(formatAsrHudError('ERROR: [twitter] 123: No video could be found in this tweet')).toBe(
      '该视频暂无可听写音轨',
    );
    expect(formatAsrHudError('Output file does not contain any stream')).toBe('该视频暂无可听写音轨');
    expect(formatAsrHudError('Server returned 403 Forbidden')).toBe('音频源受限，暂无法听写');
    expect(formatAsrHudError('Failed to decode audio slice: weird codec')).toBe(
      '听写失败，可在设置页查看日志',
    );
    expect(formatAsrHudError('这是一段非常非常非常非常非常非常非常非常非常非常非常长的提示文本')).toHaveLength(29);

    setActiveUiLang('en');
    expect(formatAsrHudError('Connection timed out')).toBe('Network issue — transcription paused');
    expect(formatAsrHudError('Server returned 403 Forbidden')).toBe('Audio source restricted');
  });

  it('selects live overlay caption for idle, interim, and finalized states', () => {
    const idle = createIdleLiveSession('local-ws');
    expect(selectLiveOverlayCaption(idle)).toEqual({
      active: false,
      original: '',
      translation: '',
      interim: false,
    });

    expect(
      selectLiveOverlayCaption({
        ...idle,
        state: 'capturing',
        interimText: 'Hello world',
        interimTranslation: '',
      }),
    ).toEqual({
      active: true,
      original: 'Hello world',
      translation: '',
      interim: true,
      pending: true,
    });

    expect(
      selectLiveOverlayCaption({
        ...idle,
        state: 'capturing',
        interimText: 'Hello world today',
        interimTranslation: '今天你好世界',
      }),
    ).toEqual({
      active: true,
      original: 'Hello world today',
      translation: '今天你好世界',
      interim: true,
      pending: false,
    });

    expect(
      selectLiveOverlayCaption({
        ...idle,
        state: 'capturing',
        interimText: '',
        segments: [{ id: 1, startMs: 0, original: 'First line', pending: true }],
      }),
    ).toEqual({
      active: true,
      original: 'First line',
      translation: '',
      interim: false,
      pending: true,
    });

    // Anti-flicker: once finalized segments exist, raw untranslated interim text does NOT flash over them
    expect(
      selectLiveOverlayCaption({
        ...idle,
        state: 'capturing',
        interimText: 'Next partial chunk',
        interimTranslation: '',
        segments: [{ id: 1, startMs: 0, original: 'First line', translation: '第一句', pending: false }],
      }),
    ).toEqual({
      active: true,
      original: 'First line',
      translation: '第一句',
      interim: false,
      pending: false,
    });

    // When interim translation IS ready, smoothly preview it
    expect(
      selectLiveOverlayCaption({
        ...idle,
        state: 'capturing',
        interimText: 'Hello world today',
        interimTranslation: '今天你好世界',
        segments: [{ id: 1, startMs: 0, original: 'First line', translation: '第一句', pending: false }],
      }),
    ).toEqual({
      active: true,
      original: 'Hello world today',
      translation: '今天你好世界',
      interim: true,
      pending: false,
    });

    expect(
      selectLiveOverlayCaption({
        ...idle,
        state: 'capturing',
        interimText: '',
        segments: [{ id: 1, startMs: 0, original: 'First line', translation: '第一句', pending: false }],
      }),
    ).toEqual({
      active: true,
      original: 'First line',
      translation: '第一句',
      interim: false,
      pending: false,
    });
  });

  it('derives HTTP origin and converts ASR segments into sorted RawCues', () => {
    expect(deriveAsrHttpOrigin('ws://127.0.0.1:8082/ws')).toBe('http://127.0.0.1:8082');
    expect(deriveAsrHttpOrigin('wss://asr.example.com/stream')).toBe('https://asr.example.com');
    expect(deriveAsrHttpOrigin('https://invalid.example.com')).toBeNull();

    expect(
      asrSegmentsToRawCues([
        { start: 2.5, end: 2.55, text: '  Second cue ' },
        { start: 0.1, end: 1.4, text: 'First cue' },
        { start: 5.0, end: 6.0, text: '   ' },
      ]),
    ).toEqual([
      { startMs: 100, endMs: 1400, text: 'First cue' },
      { startMs: 2500, endMs: 2750, text: 'Second cue' },
    ]);
  });

  it('tracks covered ranges and decides when seeks restart progressive ASR', () => {
    let ranges = addCoveredRange([], 0, 35);
    ranges = addCoveredRange(ranges, 36, 95);
    expect(ranges).toEqual([[0, 95]]);

    ranges = addCoveredRange(ranges, 300, 360);
    expect(ranges).toEqual([
      [0, 95],
      [300, 360],
    ]);

    expect(isTimeCovered(ranges, 20, 0)).toBe(true);
    expect(isTimeCovered(ranges, 20, 40)).toBe(true);
    expect(isTimeCovered(ranges, 120, 0)).toBe(false);
    expect(findNextCoveredStart(ranges, 120)).toBe(300);
    expect(findNextCoveredStart(ranges, 360)).toBeNull();

    // Resuming while inside a covered range jumps to its frontier instead of re-reading from curSec - 2
    expect(findResumeStartSec([[0, 32.9]], 13)).toBe(31);
    expect(findResumeStartSec([[0, 32.9]], 28)).toBe(31);
    expect(findResumeStartSec([[0, 32.9]], 50)).toBe(48);
    expect(findResumeStartSec([], 1)).toBe(0);

    const active = { startSec: 0, frontierSec: 95 };
    expect(shouldRestartAsrForSeek(ranges, active, 40)).toBe(false);
    expect(shouldRestartAsrForSeek(ranges, active, 320)).toBe(false);
    expect(shouldRestartAsrForSeek(ranges, active, 105)).toBe(false);
    expect(shouldRestartAsrForSeek(ranges, active, 130)).toBe(true);
    expect(shouldRestartAsrForSeek(ranges, { startSec: 120, frontierSec: 155 }, 110)).toBe(true);
    expect(shouldRestartAsrForSeek(ranges, null, 120)).toBe(true);
  });
});
