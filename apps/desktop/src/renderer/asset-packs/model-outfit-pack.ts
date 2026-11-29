import type { CharacterPackManifest } from '@pet-desktop/contracts';
import { version as appVersion } from '../../../package.json';
import type { PetDesktopBridge } from '../../shared/protocol';
import { resolvePack } from '../../shared/resolve-character-pack';
import { decodeDataUrl } from './builtin-registry';
import placeholderPortrait from './model-placeholder.png?inline';
import { loadModelPortrait, modelCharacter, modelOutfit } from './model-outfit-portraits';
import { associateSourceMotions } from '../rendering/source-motions';
import { desktopGestures } from '../rendering/gltf-actions';
import dormControllers from './model-motions/dorm-controllers.json';
import islandControllers from './model-motions/island-controllers.json';

const modelPath = 'assets/model.glb';
const portraitPath = 'assets/portrait.png';
const packVersion = '1.0.0';
const motions = ['walk', 'drag', 'sleep', 'happy', 'celebrate', 'talk', 'eat', 'wake', 'tap.head', 'tap.body'];

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Only the current outfit is requested, by canonical ID. Source paths stay in Main. */
export async function loadModelOutfitPack(
  bridge: Pick<PetDesktopBridge, 'readModelOutfit'> | undefined,
  characterId: string,
  outfitId: string | undefined,
  signal: AbortSignal,
) {
  const character = modelCharacter(characterId);
  const outfit = modelOutfit(characterId, outfitId);
  if (!character || !outfit || !bridge) throw new Error('Outfit unavailable');
  signal.throwIfAborted();
  const portrait = decodeDataUrl(await loadModelPortrait(characterId, outfit.outfitId).catch(() => undefined)
    ?? placeholderPortrait, ['image/png']);
  signal.throwIfAborted();
  const manifest: CharacterPackManifest = {
    schemaVersion: 1,
    characterId,
    packVersion,
    minAppVersion: '0.0.0',
    displayName: { 'zh-CN': character.displayName },
    thumbnail: portraitPath,
    variants: [
      { id: 'model', renderer: 'gltf', entry: modelPath },
      { id: 'still', renderer: 'static', entry: portraitPath },
    ],
    anchor: { x: 0.5, y: 1 },
    logicalSize: { w: 400, h: 600 },
    hitRegions: outfit.source === 'island' || outfit.source === 'mmd-spine-preview'
      ? [{ id: 'head', rect: [.20, .14, .60, .34] }, { id: 'body', rect: [.08, .48, .84, .485] }]
      : [{ id: 'head', rect: [.34, .045, .32, .19] }, { id: 'body', rect: [.17, .235, .66, .73] }],
    actions: { ...Object.fromEntries(motions.map(motion => [motion, { model: motion }])),
      ...(outfit.source !== 'mmd-spine-preview'
        ? Object.fromEntries(desktopGestures.map(({ id, name }) => [id, { model: name }])) : {}),
      idle: { model: 'idle', still: 'idle' } },
    cgIds: [],
    license: { owner: '原素材权利人', reference: '用户提供的本地 GLB' },
    files: [
      { path: modelPath, bytes: outfit.bytes, sha256: outfit.sha256 },
      { path: portraitPath, bytes: portrait.byteLength, sha256: await sha256(portrait) },
    ],
  };
  const pack = await resolvePack(manifest, {
    paths: () => [modelPath, portraitPath],
    async read(path, readSignal) {
      readSignal.throwIfAborted();
      if (path === portraitPath) return portrait;
      if (path !== modelPath) throw new Error('Unknown outfit resource');
      const response = await bridge.readModelOutfit(characterId, outfit.outfitId);
      readSignal.throwIfAborted();
      if (!response.ok) throw new Error('Outfit model unavailable');
      return new Uint8Array(response.data);
    },
  }, { characterId, packVersion, appVersion, signal, bundledAnimations: outfit.source === 'girls-frontline-2' });
  if (outfit.source !== 'island' && outfit.source !== 'dorm3d') return pack;
  const controllers: Readonly<Record<string, string>> = outfit.source === 'island' ? islandControllers : dormControllers;
  const family = controllers[characterId + '/' + outfit.outfitId];
  return family ? associateSourceMotions(pack, family) : pack;
}
