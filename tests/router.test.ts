import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type Settings } from '@/types/settings';
import { localBreakerOpen, resetLocalBreakerForTest } from '@/core/translator/breaker';
import { priceFor } from '@/core/translator/pricing';
import { setActiveUiLang } from '@/core/i18n';
import {
  ApiError,
  isNonTranslatableCue,
  parseJsonlLine,
  parseLineOrderFallback,
  runBatchTranslate,
  runWordLookup,
  type RunDeps,
} from '@/core/translator/router';

function makeNoopDeps(overrides: Partial<RunDeps> = {}): RunDeps {
  return {
    cacheGetMany: async (keys) => keys.map(() => null),
    cacheSet: async () => {},
    addUsage: async () => {},
    recordUsed: async () => {},
    ...overrides,
  };
}

describe('translator router', () => {
  beforeEach(() => {
    resetLocalBreakerForTest();
  });

  it('parses JSONL lines and line-order fallback', () => {
    expect(parseJsonlLine('```json\n{"i":2,"t":"你好"}\n```')).toEqual({ i: 2, t: '你好' });
    expect(parseJsonlLine('{"i":1,"t":""}')).toBeNull();
    expect(parseLineOrderFallback('1. 第一句\n2) 第二句\n3|第三句')).toEqual([
      '第一句',
      '第二句',
      '第三句',
    ]);
  });

  it('returns zero cost and local label for local-hy', () => {
    setActiveUiLang('zh-CN');
    const pZh = priceFor({
      provider: 'local-hy',
      model: 'hy-mt3-30b-a3b',
      baseUrl: 'http://127.0.0.1:8081/v1',
    });
    expect(pZh).toEqual({ in: 0, out: 0, label: 'hy-mt3-30b-a3b（本地）' });

    setActiveUiLang('en');
    const pEn = priceFor({
      provider: 'local-hy',
      model: 'hy-mt3-30b-a3b',
      baseUrl: 'http://127.0.0.1:8081/v1',
    });
    expect(pEn).toEqual({ in: 0, out: 0, label: 'hy-mt3-30b-a3b (local)' });
  });

  it('batches Qwen-MT lines with blank lines and falls back to single call on mismatch', async () => {
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      provider: 'qwen-mt-cn',
      apiKey: 'sk-test',
      model: 'qwen-mt-flash',
    };
    const callQwen = vi
      .fn()
      // First batch call returns mismatched paragraph count
      .mockImplementationOnce(async (_p, _text, _t, onDelta) => {
        onDelta('只有一段输出');
      })
      // Single-line retries
      .mockImplementationOnce(async (_p, text, _t, onDelta) => {
        onDelta(`译:${text}`);
      })
      .mockImplementationOnce(async (_p, text, _t, onDelta) => {
        onDelta(`译:${text}`);
      });

    const out: Array<{ id: number; text: string }> = [];
    const res = await runBatchTranslate(
      settings,
      [
        { id: 10, text: 'Hello' },
        { id: 11, text: 'World' },
      ],
      { onCue: (c) => out.push({ id: c.id, text: c.text }) },
      { deps: makeNoopDeps({ callQwen }) },
    );

    expect(callQwen).toHaveBeenCalledTimes(3);
    expect(out).toEqual([
      { id: 10, text: '译:Hello' },
      { id: 11, text: '译:World' },
    ]);
    expect(res.translated).toBe(2);
    expect(res.cost).toBeGreaterThan(0);
  });

  it('falls back only for missing cues when primary fails mid-way', async () => {
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      provider: 'deepseek',
      apiKey: 'sk-primary',
      model: 'deepseek-chat',
      baseUrl: 'https://api.deepseek.com/v1',
      fallbackEnabled: true,
      fallbackProvider: 'qwen-mt-cn',
      fallbackApiKey: 'sk-fb',
      fallbackModel: 'qwen-mt-flash',
      fallbackBaseUrl: 'https://maas.qianwenaiapi.com/compatible-mode/v1',
    };

    const callGeneral = vi.fn().mockImplementation(async (_p, _sys, _usr, onDelta) => {
      onDelta('{"i":1,"t":"主模型第一句"}\n');
      throw new ApiError(500, 'boom');
    });
    const callQwen = vi.fn().mockImplementation(async (_p, _text, _t, onDelta) => {
      onDelta('备选第二句');
    });

    const notices: string[] = [];
    const finalCues = new Map<number, string>();
    const res = await runBatchTranslate(
      settings,
      [
        { id: 1, text: 'First' },
        { id: 2, text: 'Second' },
      ],
      {
        onCue: (c) => {
          if (c.final) finalCues.set(c.id, c.text);
        },
        onNotice: (t) => notices.push(t),
      },
      { deps: makeNoopDeps({ callGeneral, callQwen }) },
    );

    expect(finalCues.get(1)).toBe('主模型第一句');
    expect(finalCues.get(2)).toBe('备选第二句');
    expect(callQwen).toHaveBeenCalledTimes(1);
    expect(res.used).toBe('fallback');
    expect(notices[0]).toMatch(/fallback|备选/i);
  });

  it('opens 60s circuit breaker after local-hy fails once and skips straight to fallback', async () => {
    const settings: Settings = {
      ...DEFAULT_SETTINGS,
      provider: 'local-hy',
      apiKey: '',
      model: 'hy-mt3-30b-a3b',
      baseUrl: 'http://127.0.0.1:8081/v1',
      fallbackEnabled: true,
      fallbackProvider: 'qwen-mt-cn',
      fallbackApiKey: 'sk-fb',
      fallbackModel: 'qwen-mt-flash',
      fallbackBaseUrl: 'https://maas.qianwenaiapi.com/compatible-mode/v1',
    };

    const callGeneral = vi.fn().mockRejectedValue(new Error('NETWORK:ECONNREFUSED'));
    const callQwen = vi.fn().mockImplementation(async (_p, text, _t, onDelta) => {
      onDelta(`FB:${text}`);
    });

    await runBatchTranslate(
      settings,
      [{ id: 1, text: 'One' }],
      { onCue: () => {} },
      { deps: makeNoopDeps({ callGeneral, callQwen }) },
    );
    expect(callGeneral).toHaveBeenCalledTimes(1);

    // Second call should skip dead local-hy immediately due to circuit breaker
    await runBatchTranslate(
      settings,
      [{ id: 2, text: 'Two' }],
      { onCue: () => {} },
      { deps: makeNoopDeps({ callGeneral, callQwen }) },
    );
    expect(callGeneral).toHaveBeenCalledTimes(1);
    expect(callQwen).toHaveBeenCalledTimes(2);
  });

  it('uses bare word localSinglePrompt for local-hy and contextual prompt for deepseek in runWordLookup', async () => {
    const localCall = vi.fn().mockImplementation(async (_p, _sys, _usr, onDelta) => {
      onDelta('抓住');
    });
    const localSettings: Settings = {
      ...DEFAULT_SETTINGS,
      provider: 'local-hy',
      apiKey: '',
      model: 'hy-mt3-30b-a3b',
      baseUrl: 'http://127.0.0.1:8081/v1',
    };
    await runWordLookup(
      localSettings,
      'grasped',
      'He grasped the rope tightly.',
      { onDelta: () => {}, onReset: () => {} },
      { deps: makeNoopDeps({ callGeneral: localCall }) },
    );
    expect(localCall).toHaveBeenCalledTimes(1);
    expect(localCall.mock.calls[0][2]).toBe('grasped');
    expect(localCall.mock.calls[0][2]).not.toContain('Sentence:');

    const llmCall = vi.fn().mockImplementation(async (_p, _sys, _usr, onDelta) => {
      onDelta('语境义：抓紧');
    });
    const llmSettings: Settings = {
      ...DEFAULT_SETTINGS,
      provider: 'deepseek',
      apiKey: 'sk-test',
      model: 'deepseek-chat',
      baseUrl: 'https://api.deepseek.com/v1',
    };
    await runWordLookup(
      llmSettings,
      'grasped',
      'He grasped the rope tightly.',
      { onDelta: () => {}, onReset: () => {} },
      { deps: makeNoopDeps({ callGeneral: llmCall }) },
    );
    expect(llmCall).toHaveBeenCalledTimes(1);
    expect(llmCall.mock.calls[0][2]).toContain('Word: grasped');
    expect(llmCall.mock.calls[0][2]).toContain('Sentence: He grasped the rope tightly.');
  });

  it('skips sound-effect-only cues and never trips local breaker on empty output', async () => {
    expect(isNonTranslatableCue('[music]')).toBe(true);
    expect(isNonTranslatableCue('>> [laughter] ♪')).toBe(true);
    expect(isNonTranslatableCue('(applause) ...')).toBe(true);
    expect(isNonTranslatableCue('>> That is 5 [music] minutes.')).toBe(false);
    expect(isNonTranslatableCue('你好')).toBe(false);

    const localSettings: Settings = {
      ...DEFAULT_SETTINGS,
      provider: 'local-hy',
      apiKey: '',
      model: 'hy-mt3-30b-a3b',
      baseUrl: 'http://127.0.0.1:8081/v1',
    };
    const callGeneral = vi.fn().mockImplementation(async () => {
      // Simulate empty model completion
    });
    const out: Array<{ id: number; text: string; final?: boolean }> = [];

    await runBatchTranslate(
      localSettings,
      [
        { id: 1, text: '[music]' },
        { id: 2, text: 'Hello world' },
      ],
      { onCue: (c) => out.push(c) },
      { deps: makeNoopDeps({ callGeneral }) },
    );

    expect(callGeneral).toHaveBeenCalledTimes(1);
    expect(out).toEqual([
      { id: 1, text: '[music]', final: true, cached: true },
      { id: 2, text: 'Hello world', final: true },
    ]);
    expect(await localBreakerOpen({ provider: 'local-hy' })).toBe(false);
  });
});
