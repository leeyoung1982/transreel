import { afterEach, describe, expect, it, vi } from 'vitest';
import { setActiveUiLang } from '@/core/i18n';
import {
  dispatchTranslateBatch,
  findBestTargetTrack,
  isExtensionContextValid,
  sendBg,
  startTranscribeStream,
} from '@/adapters/transport';
import type { SubtitleSessionController } from '@/core/engine/controller';

describe('findBestTargetTrack', () => {
  it('prefers zh-Hans over zh-Hant when target is 简体中文', () => {
    const tracks = [
      { id: '1', lang: 'en', isForced: false },
      { id: '2', lang: 'zh-Hant', isForced: false },
      { id: '3', lang: 'zh-Hans', isForced: false },
    ];
    expect(findBestTargetTrack(tracks, '简体中文')?.id).toBe('3');
  });

  it('falls back to zh-Hant when only Traditional Chinese exists for 简体中文', () => {
    const tracks = [
      { id: '1', lang: 'en', isForced: false },
      { id: '2', lang: 'zh-Hant', isForced: false },
      { id: '3', lang: 'th', isForced: false },
    ];
    expect(findBestTargetTrack(tracks, '简体中文')?.id).toBe('2');
  });

  it('ignores forced narrative tracks when full tracks exist', () => {
    const tracks = [
      { id: '1', lang: 'zh-Hans', isForced: true },
      { id: '2', lang: 'zh-Hant', isForced: false },
      { id: '3', lang: 'en', isForced: false },
    ];
    expect(findBestTargetTrack(tracks, '简体中文')?.id).toBe('2');
  });
});

describe('extension context invalidation guards', () => {
  afterEach(() => {
    setActiveUiLang('auto');
    vi.unstubAllGlobals();
  });

  it('handles missing runtime id without throwing unhandled rejections', async () => {
    setActiveUiLang('zh-CN');
    vi.stubGlobal('chrome', {
      runtime: {
        id: undefined,
        sendMessage: vi.fn(),
        connect: vi.fn(),
      },
    });

    expect(isExtensionContextValid()).toBe(false);
    expect(await sendBg({ type: 'open-options' })).toEqual({
      ok: false,
      error: '扩展已更新，请刷新当前页面',
    });

    const notice = vi.fn();
    const ctl = { setHudNotice: notice } as unknown as SubtitleSessionController;
    await dispatchTranslateBatch(
      { batchId: 'b1', items: [{ id: 1, text: 'hi' }], context: [], signal: new AbortController().signal },
      ctl,
      vi.fn(),
      '简体中文',
      'Test',
    );
    expect(notice).toHaveBeenCalledWith('扩展已更新，请刷新当前页面', false);

    const onError = vi.fn();
    const handle = startTranscribeStream(
      { pageUrl: 'https://www.youtube.com/watch?v=abc' },
      { onChunk: vi.fn(), onDone: vi.fn(), onError },
    );
    expect(onError).toHaveBeenCalledWith('扩展已更新，请刷新当前页面');
    handle.cancel();
  });

  it('converts thrown Extension context invalidated errors into friendly messages', async () => {
    setActiveUiLang('zh-CN');
    vi.stubGlobal('chrome', {
      runtime: {
        id: 'test-ext-id',
        sendMessage: vi.fn().mockRejectedValue(new Error('Extension context invalidated.')),
        connect: vi.fn(() => {
          throw new Error('Extension context invalidated.');
        }),
      },
    });

    expect(isExtensionContextValid()).toBe(true);
    expect(await sendBg({ type: 'open-options' })).toEqual({
      ok: false,
      error: '扩展已更新，请刷新当前页面',
    });

    const notice = vi.fn();
    const ctl = { setHudNotice: notice } as unknown as SubtitleSessionController;
    await dispatchTranslateBatch(
      { batchId: 'b2', items: [{ id: 2, text: 'yo' }], context: [], signal: new AbortController().signal },
      ctl,
      vi.fn(),
      '简体中文',
      'Test',
    );
    expect(notice).toHaveBeenCalledWith('扩展已更新，请刷新当前页面', false);

    const onError = vi.fn();
    startTranscribeStream(
      { pageUrl: 'https://www.youtube.com/watch?v=xyz' },
      { onChunk: vi.fn(), onDone: vi.fn(), onError },
    );
    expect(onError).toHaveBeenCalledWith('扩展已更新，请刷新当前页面');

    setActiveUiLang('en');
    expect(await sendBg({ type: 'open-options' })).toEqual({
      ok: false,
      error: 'Extension updated. Please refresh this page.',
    });
  });
});
