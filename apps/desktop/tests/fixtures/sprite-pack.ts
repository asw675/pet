import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { resolvePack, type ResolvedPack } from '../../src/shared/resolve-character-pack';

const atlasPath = 'assets/atlas.json';
const spritePath = 'assets/atlas.png';
const stillPath = 'assets/idle.png';
const cellSize = 128;
const columns = 6;
const timings = {
  idle: [420, 280, 420, 160], sleep: [400, 400, 400, 400], happy: [120, 140, 140, 200],
  'tap.head': [150, 150, 180, 220], talk: [160, 120, 160, 120], walk: [140, 140, 140, 140],
};
const identities = {
  'fluffy-ranger': { version: '1.0.1', fingerprint: 'e0355da39251e955a9588bbe20b2c0c477b2a8dd615e34012f3407d0f598ff7e', tint: 17 },
  nova: { version: '1.0.0', fingerprint: 'b8ccfd4e59b575ed483b87708ac3c4b431f90dfc143ea1f4a3bbfcb0815d0c6c', tint: 61 },
};
const legacyAtlasFingerprint = '701f66b111a4d07dd616e86121bec5631176027e1d3e66f70c9717940ffdbc56';

function pngChunk(tag: string, payload: Uint8Array): Buffer {
  const bytes = Buffer.concat([Buffer.from(tag, 'ascii'), payload]);
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) === 1 ? 0xedb88320 : 0);
  }
  const length = Buffer.alloc(4);
  const checksum = Buffer.alloc(4);
  length.writeUInt32BE(payload.byteLength);
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, bytes, checksum]);
}

function colorGridPng(width: number, height: number, tint: number): Uint8Array<ArrayBuffer> {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const row = width * 4 + 1;
  const rgba = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const cell = Math.floor(y / cellSize) * columns + Math.floor(x / cellSize);
      const offset = y * row + 1 + x * 4;
      rgba[offset] = (cell * 29 + tint) % 256;
      rgba[offset + 1] = (cell * 7 + tint) % 256;
      rgba[offset + 2] = tint;
      rgba[offset + 3] = 255;
    }
  }
  return new Uint8Array(Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(rgba)), pngChunk('IEND', new Uint8Array()),
  ]));
}

export async function makeSpriteTestPack(characterId: keyof typeof identities): Promise<ResolvedPack> {
  const { version, fingerprint, tint } = identities[characterId];
  const size = { w: cellSize * columns, h: cellSize * 4 };
  let cell = 0;
  const clips = Object.fromEntries(Object.entries(timings).map(([id, durations]) => [id, {
    frames: durations.map(durationMs => {
      const rect = [(cell % columns) * cellSize, Math.floor(cell / columns) * cellSize, cellSize, cellSize];
      cell++;
      return { rect, durationMs };
    }),
  }]));
  const atlas = { schemaVersion: 1, image: spritePath, size, clips };
  const files = new Map<string, Uint8Array<ArrayBuffer>>([
    [atlasPath, new TextEncoder().encode(JSON.stringify(atlas))],
    [spritePath, colorGridPng(size.w, size.h, tint)],
    [stillPath, colorGridPng(cellSize, cellSize, tint)],
  ]);
  const mappings = Object.fromEntries(Object.keys(timings).map(action => [action, { sprite: action }]));
  const pack = await resolvePack({
    schemaVersion: 1, characterId, packVersion: version, minAppVersion: '0.0.0',
    displayName: { 'zh-CN': '测试图集' }, thumbnail: stillPath,
    variants: [
      { id: 'sprite', renderer: 'sprite', entry: atlasPath },
      { id: 'still', renderer: 'static', entry: stillPath },
    ],
    anchor: { x: .5, y: 1 }, logicalSize: { w: cellSize, h: cellSize },
    hitRegions: [{ id: 'head', rect: [.3, .35, .4, .24] }, { id: 'body', rect: [.35, .67, .3, .2] }],
    actions: { ...mappings, idle: { sprite: 'idle', still: 'idle' } }, cgIds: [],
    license: { owner: 'Test fixture', reference: 'Synthesized color tiles' },
    files: [...files].map(([path, bytes]) => ({ path, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') })),
  }, {
    paths: () => [...files.keys()],
    read: async path => files.get(path)!,
  }, { characterId, packVersion: version, appVersion: '0.0.0' });

  // Renderer-only tests simulate the identity of a previously verified authored
  // mouth atlas. The actual synthetic PNGs still pass resolvePack with their own digests.
  return { ...pack, manifest: { ...pack.manifest, files: pack.manifest.files.map(file => ({ ...file,
    sha256: file.path === spritePath ? fingerprint : file.path === atlasPath ? legacyAtlasFingerprint : file.sha256,
  })) } };
}
