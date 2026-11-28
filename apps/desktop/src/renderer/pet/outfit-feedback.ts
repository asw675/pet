import type { AdaptiveRenderState } from '../rendering/adaptive-renderer-host';

export type OutfitLoadReason = 'initial' | 'change' | 'retry';

/** A static renderer can also have a valid first frame. Only the model's own
 * frame confirms the selected 3D outfit is on screen. */
export function hasOutfitModelFrame(state: AdaptiveRenderState): boolean {
  return state.stage === 'ready' && state.hasFrame && state.backend === 'gltf-webgl';
}

export function outfitFeedbackFor(state: AdaptiveRenderState, label: string, reason: OutfitLoadReason) {
  if (state.stage === 'loading') {
    if (reason === 'initial') return null;
    return { stage: 'loading', message: reason === 'retry' ? '正在重新加载模型…' : '正在换装…' } as const;
  }
  if (hasOutfitModelFrame(state)) {
    if (reason === 'initial') return null;
    return { stage: 'ready', message: (reason === 'retry' ? '已显示' : '已换为') + '「' + label + '」' } as const;
  }
  return { stage: 'fallback', message: '「' + label + '」模型暂时无法显示，已使用立绘' } as const;
}
