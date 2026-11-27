/// <reference types="vite/client" />

import { version as appVersion } from '../../../package.json';
import { builtinPackVersion, builtinCharacterIds } from '../../shared/character-pack-ipc';
import { resolvePack, type PackSource, type ResolvedPack } from '../../shared/resolve-character-pack';

// Only the application's built-in data is registered here. No arbitrary URL,
// absolute paths, directory browsing, dynamically supplied JS or fetch(file:).
// Vite imports each model lazily as bytes in a local module, including in the
// packaged file-origin renderer where fetch() cannot be used for local files.
const manifests = import.meta.glob<unknown>('./builtin/*/manifest.json', { import: 'default' });
const atlasFiles = import.meta.glob<string>('./builtin/*/assets/**/*.json', { query: '?raw', import: 'default' });
const imageFiles = import.meta.glob<string>('./builtin/*/assets/**/*.png', { query: '?inline', import: 'default' });
const glbFiles = import.meta.glob<string>('./builtin/*/assets/**/*.glb', { query: '?url&inline', import: 'default' });

export function decodeDataUrl(url: string, mimeTypes: readonly string[]): Uint8Array<ArrayBuffer> {
  const prefix = mimeTypes.map(type => `data:${type};base64,`).find(type => url.startsWith(type));
  if (!prefix) throw new Error('Invalid built-in asset encoding');
  const binary = atob(url.slice(prefix.length));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export function builtinPackIds(): readonly string[] { return [...builtinCharacterIds]; }

export async function loadBuiltinPack(characterId: string, signal?: AbortSignal): Promise<ResolvedPack> {
  const packVersion = builtinPackVersion(characterId);
  if (packVersion === undefined) throw new Error('Built-in character pack unavailable');
  signal?.throwIfAborted();
  const prefix = `./builtin/${characterId}/`;
  const readManifest = manifests[`${prefix}manifest.json`];
  if (!readManifest) throw new Error('Built-in character pack unavailable');
  const readers = new Map<string, () => Promise<Uint8Array>>();
  for (const [file, load] of Object.entries(atlasFiles)) {
    if (file.startsWith(prefix)) readers.set(file.slice(prefix.length), async () => new TextEncoder().encode(await load()));
  }
  for (const [file, load] of Object.entries(imageFiles)) {
    if (file.startsWith(prefix)) readers.set(file.slice(prefix.length), async () => decodeDataUrl(await load(), ['image/png']));
  }
  for (const [file, load] of Object.entries(glbFiles)) {
    if (file.startsWith(prefix)) readers.set(file.slice(prefix.length), async () =>
      decodeDataUrl(await load(), ['model/gltf-binary', 'application/octet-stream']));
  }
  const source: PackSource = {
    paths: () => [...readers.keys()],
    async read(path, readSignal) {
      readSignal.throwIfAborted();
      const read = readers.get(path);
      if (!read) throw new Error('Built-in asset unavailable');
      const bytes = await read();
      readSignal.throwIfAborted();
      return bytes;
    },
  };
  const manifest = await readManifest();
  signal?.throwIfAborted();
  return resolvePack(manifest, source, { characterId, packVersion, appVersion, ...(signal ? { signal } : {}) });
}
