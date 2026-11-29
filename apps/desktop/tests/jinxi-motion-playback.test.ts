import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { readLibraryModel } from '../src/main/model-library';
import { loadModelOutfitPack } from '../src/renderer/asset-packs/model-outfit-pack';
import { groupMenuMotions } from '../src/renderer/pet/motion-picker';
import { GltfRenderer } from '../src/renderer/rendering/gltf-renderer';
import { SourceMotionPlayer } from '../src/renderer/rendering/source-motions';

// Real GLB loading, binding, action scheduling and pose evaluation, without a GPU.
vi.mock('three', async importOriginal => ({
  ...await importOriginal<typeof import('three')>(),
  WebGLRenderer: class {
    setSize() {} setClearColor() {} render() {} dispose() {} forceContextLoss() {}
  },
}));

const library = fileURLToPath(new URL('../model-library/', import.meta.url));
const bridge = { readModelOutfit: (characterId: string, outfitId: string) => readLibraryModel(library, { characterId, outfitId }) };
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.skipIf(!existsSync(new URL('../model-library/jinxi/', import.meta.url)))(
  'plays the chosen borrowed curve on both Jinxi rigs, independently of idle, gestures and the previous outfit', async () => {
    vi.stubGlobal('self', globalThis);
    vi.stubGlobal('createImageBitmap', async (blob: Blob, options?: ImageBitmapOptions) => {
      const png = new DataView(await blob.arrayBuffer());
      return { width: options?.resizeWidth ?? png.getUint32(16), height: options?.resizeHeight ?? png.getUint32(20), close() {} };
    });
    const pose = vi.spyOn(SourceMotionPlayer.prototype, 'pose');
    const gl = { isContextLost: () => false,
      readPixels: (_x: number, _y: number, _w: number, _h: number, _format: number, _type: number, pixels: Uint8Array) => pixels.fill(255) };
    const surface = Object.assign(new EventTarget(), { width: 400, height: 600, getContext: () => gl });
    const renderer = new GltfRenderer(event => { throw new Error(event); });
    const profile = { reducedMotion: false, resolutionScale: 1, maxFps: 30 } as const;
    await renderer.init(surface as unknown as HTMLCanvasElement, profile);
    renderer.resize(400, 600, 1);
    const play = (semanticId: string) => renderer.play({ requestId: crypto.randomUUID(), semanticId, priority: 10, blendMs: 0, loop: false });
    const signal = new AbortController().signal;
    let previous: ReturnType<typeof play> | undefined;
    try {
      for (const outfit of ['wuwa-10011', 'wuwa-20011']) {
        const pack = await loadModelOutfitPack(bridge, 'jinxi', outfit, signal);
        await renderer.loadPack(pack, signal);
        if (previous) await expect(previous).resolves.toMatchObject({ status: 'interrupted' });
        expect(renderer.hasDrawnFrame).toBe(true);
        const groups = groupMenuMotions(renderer.sourceMotions);
        expect(groups.universal).toHaveLength(12);
        expect(groups.borrowed.map(({ id, borrowedFrom }) => [id, borrowedFrom])).toEqual([
          ['borrowed.aegir.shake', '埃吉尔'], ['borrowed.aegir.think', '埃吉尔'], ['borrowed.aegir.shy', '埃吉尔'],
          ['borrowed.new-jersey.hello', '新泽西'], ['borrowed.sirius.surprise', '天狼星'],
        ]);
        pose.mockClear();
        renderer.tick(.25);
        expect(pose).not.toHaveBeenCalled();
        for (const option of groups.borrowed) {
          const first = play(option.id);
          renderer.tick(.2);
          renderer.tick(.2);
          expect(pose).toHaveBeenLastCalledWith('source.' + option.name, .4, 1);
          const replay = play(option.id);
          await expect(first).resolves.toMatchObject({ status: 'interrupted' });
          renderer.tick(.2);
          expect(pose).toHaveBeenLastCalledWith('source.' + option.name, .2, 1);
          const wave = play('gesture.wave');
          await expect(replay).resolves.toMatchObject({ status: 'interrupted' });
          pose.mockClear();
          for (let i = 0; i < 10; i++) renderer.tick(.25);
          expect(pose).not.toHaveBeenCalled();
          await expect(wave).resolves.toMatchObject({ status: 'completed' });
        }
        previous = play('borrowed.aegir.think');
        renderer.tick(.2);
      }
      renderer.setQuality({ ...profile, reducedMotion: true });
      await expect(previous).resolves.toMatchObject({ status: 'interrupted' });
      await expect(play('borrowed.sirius.surprise')).resolves.toMatchObject({ status: 'interrupted' });
    } finally { renderer.destroy(); }
  }, 30_000,
);
