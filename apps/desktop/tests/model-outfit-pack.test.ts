import { readFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import { loadModelOutfitPack } from '../src/renderer/asset-packs/model-outfit-pack';
import type { PetDesktopBridge } from '../src/shared/protocol';

describe('model library outfit pack', () => {
  it('requests only the chosen outfit and retains a verified fallback image', async () => {
    const bytes = new Uint8Array(await readFile(new URL(
      '../src/renderer/asset-packs/builtin/aegir-dorm/assets/model.glb', import.meta.url)));
    const readModelOutfit = vi.fn<PetDesktopBridge['readModelOutfit']>().mockResolvedValue({ ok: true, data: bytes.buffer });
    const pack = await loadModelOutfitPack({ readModelOutfit }, 'aegir', 'dorm-noshoes', new AbortController().signal);
    expect(readModelOutfit).toHaveBeenCalledExactlyOnceWith('aegir', 'dorm-noshoes');
    expect(pack.manifest.characterId).toBe('aegir');
    expect(pack.variants.map(variant => variant.renderer)).toEqual(['gltf', 'static']);
    expect(pack.readAsset('assets/model.glb')).toHaveLength(bytes.byteLength);
    expect(pack.readAsset(pack.manifest.thumbnail)).toBeInstanceOf(Uint8Array);
  }, 30_000);

  it('rejects an outfit that is not owned by this character before requesting asset bytes', async () => {
    const readModelOutfit = vi.fn<PetDesktopBridge['readModelOutfit']>();
    await expect(loadModelOutfitPack({ readModelOutfit }, 'aegir', 'dorm-racing', new AbortController().signal))
      .rejects.toThrow('Outfit unavailable');
    expect(readModelOutfit).not.toHaveBeenCalled();
  });
});
