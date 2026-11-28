import { describe, expect, it } from 'vitest';
import { outfitFeedbackFor } from '../src/renderer/pet/outfit-feedback';
import type { AdaptiveRenderState } from '../src/renderer/rendering/adaptive-renderer-host';

describe('desktop outfit feedback', () => {
  const frame: AdaptiveRenderState = { characterId: 'aegir', stage: 'ready', backend: 'gltf-webgl', hasFrame: true };
  const label = '宿舍 · 常服';

  it('waits for the new GLB frame even when an old frame remains visible', () => {
    expect(outfitFeedbackFor({ ...frame, stage: 'loading' }, label, 'change')?.stage).toBe('loading');
    expect(outfitFeedbackFor(frame, label, 'change')).toEqual({ stage: 'ready', message: '已换为「宿舍 · 常服」' });
    expect(outfitFeedbackFor(frame, label, 'initial')).toBeNull();
  });

  it('offers a retry for every portrait fallback, including on first launch, and acknowledges a successful retry', () => {
    for (const backend of ['canvas2d', 'pixi-webgl', 'portrait'] as const) {
      const fallback = outfitFeedbackFor({ ...frame, backend, stage: backend === 'portrait' ? 'fallback' : 'ready' }, label, 'initial');
      expect(fallback?.stage).toBe('fallback');
    }
    expect(outfitFeedbackFor({ ...frame, stage: 'loading' }, label, 'retry')?.message).toBe('正在重新加载模型…');
    expect(outfitFeedbackFor(frame, label, 'retry')).toEqual({ stage: 'ready', message: '已显示「宿舍 · 常服」' });
  });
});
