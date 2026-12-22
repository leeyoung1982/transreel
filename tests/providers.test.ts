import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  inferQwenProviderByUrl,
  isKnownQwenUrl,
  probeQwenAuto,
} from '@/core/translator/providers';
import { PRESETS } from '@/types/settings';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('qwen platform helpers and auto-probe', () => {
  it('infers Qwen platform from URL including typo and trailing slashes', () => {
    expect(inferQwenProviderByUrl('https://dashscope.aliyuncs.com/compatible-mode/v1/')).toBe(
      'qwen-mt',
    );
    expect(inferQwenProviderByUrl('https://maas.qianwenaiapi.com/compatible-mode/v1')).toBe(
      'qwen-mt-cn',
    );
    expect(inferQwenProviderByUrl('https://maas.qianwenai.com/compatible-mode/v1')).toBe(
      'qwen-mt-cn',
    );
    expect(
      inferQwenProviderByUrl('https://ap-southeast-1.maas.qwencloudapi.com/compatible-mode/v1'),
    ).toBe('qwen-mt-intl');
    expect(inferQwenProviderByUrl('https://api.openai.com/v1')).toBeNull();

    expect(isKnownQwenUrl('')).toBe(true);
    expect(isKnownQwenUrl('https://dashscope.aliyuncs.com/compatible-mode/v1/')).toBe(true);
    expect(isKnownQwenUrl('https://maas.qianwenai.com/compatible-mode/v1')).toBe(true);
    expect(isKnownQwenUrl('https://custom.proxy.local/v1')).toBe(false);
  });

  it('probes all 3 Qwen endpoints even when the first returns 400 or 404', async () => {
    const called: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        called.push(url);
        if (url.includes('maas.qianwenaiapi.com')) {
          return new Response('bad request', { status: 400 });
        }
        if (url.includes('dashscope.aliyuncs.com')) {
          return new Response(JSON.stringify({ choices: [] }), { status: 200 });
        }
        return new Response('not found', { status: 404 });
      }),
    );

    const res = await probeQwenAuto({
      provider: 'qwen-mt-cn',
      apiKey: '  sk-bailian  ',
      model: 'qwen-mt-flash',
      baseUrl: PRESETS['qwen-mt-cn'].url,
    });

    expect(res.ok).toBe(true);
    expect(res.provider).toBe('qwen-mt');
    expect(called.length).toBeGreaterThanOrEqual(2);
    expect(called[1]).toContain('dashscope.aliyuncs.com');
  });

  it('tries URL-inferred endpoint first when provider and baseUrl disagree', async () => {
    const called: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        called.push(url);
        return new Response(JSON.stringify({ choices: [] }), { status: 200 });
      }),
    );

    const res = await probeQwenAuto({
      provider: 'qwen-mt-cn',
      apiKey: 'sk-bailian',
      model: 'qwen-mt-flash',
      baseUrl: PRESETS['qwen-mt'].url,
    });

    expect(res.ok).toBe(true);
    expect(res.provider).toBe('qwen-mt');
    expect(called).toHaveLength(1);
    expect(called[0]).toContain('dashscope.aliyuncs.com');
  });
});
