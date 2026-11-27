import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { modelRoster } from '@pet-desktop/domain/model-roster';
import { modelOutfitByteLimit, type ModelOutfitReadResult, type ModelOutfitRequest } from '../shared/model-outfit-ipc';

export async function readLibraryModel(root: string, { characterId, outfitId }: ModelOutfitRequest): Promise<ModelOutfitReadResult> {
  const character = modelRoster.find(entry => entry.characterId === characterId);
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
