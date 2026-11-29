import { mkdtemp, mkdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { LocalModelLibrary } from '../src/main/model-library';
import { createControlCenterBridge, createPetBridge, type DesktopIpcPort } from '../src/preload/bridge';
import { availableOutfit, availableOutfits, libraryCharacters, missingModelKeys } from '../src/shared/model-library-selection';
import { DESKTOP_IPC } from '../src/shared/protocol';

const first = { characterId: 'jinxi', outfitId: 'wuwa-10011' };
const second = { characterId: 'jinxi', outfitId: 'wuwa-20011' };

it('moves precisely the chosen resource, falls forward, and discovers removals after restart', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'pet-model-removal-'));
  try {
    const root = join(temp, 'library');
    const file = (outfit: string) => join(root, 'jinxi', outfit, 'model.glb');
    for (const { outfitId } of [first, second]) {
      await mkdir(dirname(file(outfitId)), { recursive: true });
      await writeFile(file(outfitId), outfitId);
    }
    let removedCount = 0;
    const trash = vi.fn((path: string) => rename(path, join(temp, 'removed-' + ++removedCount)));
    const library = new LocalModelLibrary(root, trash);
    const character = libraryCharacters.get(first.characterId)!;
    const canDelete = () => true;
    const options = async () => missingModelKeys((await library.state()).missing);
    expect(availableOutfit(character, undefined, await options())?.outfitId).toBe(first.outfitId);
    await expect(library.delete(first, () => false)).resolves.toEqual({ ok: false, code: 'FORBIDDEN' });
    expect(trash).not.toHaveBeenCalled();
    await expect(library.delete({ ...first, outfitId: '../outside' }, canDelete)).resolves.toEqual({ ok: false, code: 'NOT_FOUND' });
    const actual = await realpath(file(first.outfitId));
    expect((await library.delete(first, canDelete)).ok).toBe(true);
    expect(trash).toHaveBeenCalledExactlyOnceWith(actual);
    await expect(stat(file(first.outfitId))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(availableOutfit(character, first.outfitId, await options())?.outfitId).toBe(second.outfitId);
    expect(availableOutfits(character, await options())).toHaveLength(1);
    expect(availableOutfit(character, 'not-this-outfit', await options())).toBeUndefined();
    const restarted = new LocalModelLibrary(root, trash);
    expect((await restarted.state()).missing).toContainEqual(first);
    const blocked = new LocalModelLibrary(root, async () => { throw new Error('Permission denied'); });
    await expect(blocked.delete(second, canDelete)).resolves.toEqual({ ok: false, code: 'STORAGE_ERROR' });
    expect((await blocked.state()).missing).not.toContainEqual(second);
    expect((await restarted.delete(second, canDelete)).ok).toBe(true);
    expect(availableOutfits(character, missingModelKeys((await restarted.state()).missing))).toEqual([]);
    await rename(join(temp, 'removed-1'), file(first.outfitId));
    expect((await new LocalModelLibrary(root, trash).state()).missing).not.toContainEqual(first);
  } finally { await rm(temp, { recursive: true, force: true }); }
});

it('limits deletion to the control center bridge and only accepts typed outfit IDs', async () => {
  const reply = { ok: true, state: { revision: 1, missing: [first] } };
  const invoke = vi.fn<DesktopIpcPort['invoke']>().mockResolvedValue(reply);
  const ipc = { invoke, on: vi.fn(), removeListener: vi.fn() };
  const center = createControlCenterBridge(ipc);
  expect(createPetBridge(ipc)).not.toHaveProperty('deleteModelOutfit');
  await expect(center.deleteModelOutfit({ ...first, outfitId: '../outside' })).resolves.toEqual({ ok: false, code: 'INVALID_REQUEST' });
  expect(invoke).not.toHaveBeenCalled();
  await expect(center.deleteModelOutfit(first)).resolves.toEqual(reply);
  expect(invoke).toHaveBeenCalledExactlyOnceWith(DESKTOP_IPC.modelLibraryDelete, first);
});
