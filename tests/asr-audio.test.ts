import { describe, expect, it } from 'vitest';
import { computeRms, downsampleFloat32, float32ToInt16Pcm } from '@/core/asr/audio';

describe('asr audio DSP', () => {
  it('downsamples 48kHz to 16kHz by 3x bucket averaging', () => {
    const input = new Float32Array([0.1, 0.2, 0.3, 0.6, 0.6, 0.6]);
    const out = downsampleFloat32(input, 48_000, 16_000);
    expect(out.length).toBe(2);
    expect(out[0]).toBeCloseTo(0.2, 5);
    expect(out[1]).toBeCloseTo(0.6, 5);
  });

  it('converts Float32 PCM to clamped Int16 PCM', () => {
    const out = float32ToInt16Pcm(new Float32Array([-1.5, -1, 0, 1, 2.0]));
    expect(Array.from(out)).toEqual([-32768, -32768, 0, 32767, 32767]);
  });

  it('computes RMS accurately', () => {
    expect(computeRms(new Float32Array([]))).toBe(0);
    expect(computeRms(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5, 5);
  });
});
