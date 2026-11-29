import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { readLibraryModel } from '../src/main/model-library';
import { createPetBridge } from '../src/preload/bridge';
import { loadModelOutfitPack } from '../src/renderer/asset-packs/model-outfit-pack';
import { createGltfActions } from '../src/renderer/rendering/gltf-actions';
import { loadSourceMotions } from '../src/renderer/rendering/source-motions';
import { modelOutfitByteLimit, modelOutfitReadResultSchema, modelOutfitRequestSchema } from '../src/shared/model-outfit-ipc';
import { DESKTOP_IPC, type PetDesktopBridge } from '../src/shared/protocol';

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

  // Original game models are staged locally before packaging and omitted from the repository.
  const library = new URL('../model-library/', import.meta.url);
  it.skipIf(!existsSync(new URL('jinxi/', library)))('loads both staged Jinxi outfits through the pet bridge with their matching portraits', async () => {
    const bridge = createPetBridge({
      async invoke(channel, payload) {
        expect(channel).toBe(DESKTOP_IPC.modelOutfitRead);
        return readLibraryModel(fileURLToPath(library), modelOutfitRequestSchema.parse(payload));
      },
      on: vi.fn(), removeListener: vi.fn(),
    });
    const expectedModels = {
      'wuwa-10011': '296eb6ee63bec4c57cf1762556242771b2763836547505ad5f86c00a99553b0a',
      'wuwa-20011': '67c5b7039514e5734891b80f0be66e6c39d6ff880ca1f98f07a2466fcfcdd828',
    };
    const portraits = new Set<string>();
    for (const [outfitId, modelHash] of Object.entries(expectedModels)) {
      const pack = await loadModelOutfitPack(bridge, 'jinxi', outfitId, new AbortController().signal);
      const { menuMotions } = createGltfActions(pack.manifest.actions, 'model');
      expect(menuMotions.map(motion => motion.id)).toEqual([
        'gesture.wave', 'gesture.nod', 'gesture.look-around', 'gesture.bow', 'gesture.walk', 'gesture.wake',
      ]);
      expect(pack.manifest.characterId).toBe('jinxi');
      expect(pack.variants.map(variant => variant.renderer)).toEqual(['gltf', 'static']);
      expect(pack.manifest.files.find(file => file.path === 'assets/model.glb')?.sha256).toBe(modelHash);
      const expectedPortrait = await readFile(new URL(
        `../src/renderer/asset-packs/model-portraits/jinxi/${outfitId}.png`, import.meta.url));
      const actualPortrait = pack.readAsset(pack.manifest.thumbnail)!;
      const portraitHash = createHash('sha256').update(actualPortrait).digest('hex');
      expect(portraitHash).toBe(createHash('sha256').update(expectedPortrait).digest('hex'));
      portraits.add(portraitHash);
      await expect(loadSourceMotions(pack)).resolves.toBeUndefined();
    }
    expect(portraits.size).toBe(2);
  }, 30_000);

  it('rejects model data above the outfit transfer limit', () => {
    const oversized = new ArrayBuffer(modelOutfitByteLimit + 1);
    expect(modelOutfitReadResultSchema.safeParse({ ok: true, data: oversized }).success).toBe(false);
  });

  it.skipIf(!existsSync(new URL('snow-fenny/', library)))('loads the 3D and 2D outfits of one MMD character via the same identity', async () => {
    const readModelOutfit: PetDesktopBridge['readModelOutfit'] = (characterId, outfitId) =>
      readLibraryModel(fileURLToPath(library), { characterId, outfitId });
    const signal = new AbortController().signal;
    const model = await loadModelOutfitPack({ readModelOutfit }, 'snow-fenny', 'mmd-01', signal);
    const preview = await loadModelOutfitPack({ readModelOutfit }, 'snow-fenny', 'spine-01', signal);
    expect(model.manifest.characterId).toBe(preview.manifest.characterId);
    expect(createGltfActions(model.manifest.actions, 'model').menuMotions).toHaveLength(6);
    expect(createGltfActions(preview.manifest.actions, 'model').menuMotions).toHaveLength(0);
    expect(preview.readAsset(preview.manifest.thumbnail)).not.toEqual(model.readAsset(model.manifest.thumbnail));
    await expect(loadSourceMotions(model)).resolves.toBeUndefined();
  }, 30_000);
});
