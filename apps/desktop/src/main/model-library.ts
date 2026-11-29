import { createHash } from 'node:crypto';
import { lstat, open, realpath } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { modelOutfitByteLimit, type ModelLibraryDeleteResult, type ModelLibraryState, type ModelOutfitReadResult,
  type ModelOutfitRequest } from '../shared/model-outfit-ipc';
import { libraryCharacters, libraryKey } from '../shared/model-library-selection';

export async function readLibraryModel(root: string, { characterId, outfitId }: ModelOutfitRequest): Promise<ModelOutfitReadResult> {
  const character = libraryCharacters.get(characterId);
  const outfit = character?.outfits.find(entry => entry.outfitId === outfitId);
  if (!character || !outfit) return { ok: false, code: 'NOT_FOUND' };
  if (!Number.isSafeInteger(outfit.bytes) || outfit.bytes < 32 || outfit.bytes > modelOutfitByteLimit) {
    return { ok: false, code: 'LOAD_FAILED' };
  }
  try {
    const handle = await open(join(root, character.characterId, outfit.outfitId, 'model.glb'), 'r');
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size !== outfit.bytes) return { ok: false, code: 'LOAD_FAILED' };
      const data = new Uint8Array(outfit.bytes);
      let offset = 0;
      while (offset < data.length) {
        const result = await handle.read(data, offset, data.length - offset, offset);
        if (result.bytesRead === 0) return { ok: false, code: 'LOAD_FAILED' };
        offset += result.bytesRead;
      }
      if (createHash('sha256').update(data).digest('hex') !== outfit.sha256) return { ok: false, code: 'LOAD_FAILED' };
      return { ok: true, data: data.buffer };
    } finally { await handle.close(); }
  } catch {
    return { ok: false, code: 'LOAD_FAILED' };
  }
}

/** Main owns the library projection. The installation's files determine which
 * outfits can load, including files restored from the recycling bin on restart. */
export class LocalModelLibrary {
  private initialized: Promise<void> | undefined;
  private revision = 0;
  private readonly missing = new Map<string, ModelOutfitRequest>();
  private readonly deleting = new Set<string>();

  constructor(private readonly root: string, private readonly trash: (path: string) => Promise<void>) {}

  private load(): Promise<void> {
    return this.initialized ??= Promise.all([...libraryCharacters.values()].flatMap(character =>
      character.outfits.map(async outfit => {
        const request = { characterId: character.characterId, outfitId: outfit.outfitId };
        try {
          if ((await lstat(this.path(request))).isFile()) return;
        } catch { /* Unavailable in this installation. */ }
        this.missing.set(libraryKey(request.characterId, request.outfitId), request);
      }))).then(() => undefined);
  }

  private path(request: ModelOutfitRequest): string {
    return join(this.root, request.characterId, request.outfitId, 'model.glb');
  }

  async state(): Promise<ModelLibraryState> {
    await this.load();
    return { revision: this.revision, missing: [...this.missing.values()] };
  }

  async delete(request: ModelOutfitRequest, stillAuthorized: () => boolean): Promise<ModelLibraryDeleteResult> {
    const { characterId, outfitId } = request;
    if (!libraryCharacters.get(characterId)?.outfits.some(outfit => outfit.outfitId === outfitId)) {
      return { ok: false, code: 'NOT_FOUND' };
    }
    const key = libraryKey(characterId, outfitId);
    if (this.deleting.has(key)) return { ok: false, code: 'BUSY' };
    this.deleting.add(key);
    try {
      await this.load();
      if (!stillAuthorized()) return { ok: false, code: 'FORBIDDEN' };
      if (this.missing.has(key)) return { ok: true, state: await this.state() };
      const path = this.path(request);
      const [root, actual, info] = await Promise.all([realpath(this.root), realpath(path), lstat(path)]);
      const expected = join(characterId, outfitId, 'model.glb');
      if (!info.isFile() || relative(root, actual) !== expected || relative(resolve(path), actual) !== '') {
        return { ok: false, code: 'STORAGE_ERROR' };
      }
      if (!stillAuthorized()) return { ok: false, code: 'FORBIDDEN' };
      await this.trash(actual);
      this.missing.set(key, request);
      this.revision++;
      return { ok: true, state: await this.state() };
    } catch {
      return { ok: false, code: 'STORAGE_ERROR' };
    } finally {
      this.deleting.delete(key);
    }
  }
}
