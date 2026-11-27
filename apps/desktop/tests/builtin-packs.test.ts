import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { characterPackManifestSchema } from '@pet-desktop/contracts';
import { CHARACTER_CATALOG, getCharacterOutfits } from '@pet-desktop/domain/character-catalog';
import { builtinPackIds, loadBuiltinPack } from '../src/renderer/asset-packs/builtin-registry';
import { resolvePack } from '../src/shared/resolve-character-pack';

const root = fileURLToPath(new URL('../src/renderer/asset-packs/builtin/', import.meta.url));
const builtins = [
  { characterId: 'aegir-island', outfitId: 'island-00', modelHash: '34f6d8a9fff1db4d8ee8c68b39fa1c4188977d44cf68b162c945e3d943615c8d' },
  { characterId: 'aegir-dorm', outfitId: 'dorm-noshoes', modelHash: 'e144721ee4c5e1c1c6dd1d4a78e213f64e610eb76ea3ee83e9f229e88fc27e2a' },
];
const packIds = builtins.map(({ characterId }) => characterId);

function collectFiles(directory: string, packRoot: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    const info = lstatSync(path);
    if (info.isSymbolicLink()) throw new Error('Built-in pack cannot contain symbolic links');
    if (info.isDirectory()) return collectFiles(path, packRoot);
    if (!info.isFile()) throw new Error('Built-in pack must contain regular data files');
    return [relative(packRoot, path).split(sep).join('/')];
  }).sort();
}

describe('versioned built-in character fixtures', () => {
  it.each(builtins)('validates actual on-disk bytes and the entire $characterId directory', async ({ characterId, modelHash }) => {
    const directory = join(root, characterId);
    const manifest = characterPackManifestSchema.parse(JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8')));
    const expected = ['manifest.json', ...manifest.files.map((file) => file.path)].sort();
    expect(collectFiles(directory, directory)).toEqual(expected);
    for (const file of manifest.files) {
      const bytes = readFileSync(join(directory, file.path));
      expect(bytes.length).toBe(file.bytes);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(file.sha256);
    }
    expect(manifest.files.find(file => file.path === 'assets/model.glb')?.sha256).toBe(modelHash);
    const resolved = await resolvePack(manifest, {
      paths: () => expected.filter((path) => path !== 'manifest.json'),
      read: async (path) => new Uint8Array(readFileSync(join(directory, path))),
    }, { characterId, packVersion: '1.0.1', appVersion: '0.0.0' });
    expect(resolved.manifest.characterId).toBe(characterId);
    expect(resolved.manifest.logicalSize).toEqual({ w: 400, h: 600 });
    expect(resolved.variants.map((variant) => variant.renderer)).toEqual(['gltf', 'static']);
  });

  it('exposes the legacy packs as fallbacks for two outfits on the same roster entry', async () => {
    expect([...builtinPackIds()].sort()).toEqual([...packIds].sort());
    expect(readdirSync(root).sort()).toEqual([...packIds].sort());
    expect(CHARACTER_CATALOG.filter(character => character.characterId.startsWith('aegir')).map(character => character.characterId))
      .toEqual(['aegir']);
    const outfits = getCharacterOutfits('aegir');
    for (const { outfitId, modelHash } of builtins) {
      expect(outfits.find(outfit => outfit.outfitId === outfitId)?.sha256).toBe(modelHash);
    }
    await expect(loadBuiltinPack('aegir')).rejects.toThrow();
    await expect(loadBuiltinPack('https://example.invalid/pack')).rejects.toThrow();
    await expect(loadBuiltinPack('../../outside')).rejects.toThrow();
  });

  it.each(packIds)('resolves %s through Vite data imports without any network or filesystem bridge', async (characterId) => {
    const resolved = await loadBuiltinPack(characterId);
    expect(resolved.manifest.characterId).toBe(characterId);
    expect(Array.from(resolved.readAsset('assets/model.glb')!.subarray(0, 4))).toEqual([0x67, 0x6c, 0x54, 0x46]);
    const thumbnail = resolved.readAsset(resolved.manifest.thumbnail);
    expect(thumbnail?.length).toBeGreaterThan(8);
    expect([...thumbnail!.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    // Returned data cannot mutate the prepared asset storage.
    thumbnail![0] = 0;
    expect(resolved.readAsset(resolved.manifest.thumbnail)?.[0]).toBe(137);
  }, 20_000);
});
