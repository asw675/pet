import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { InstalledCharacterPacks } from '../src/main/installed-character-packs';
import { createControlCenterBridge, createPetBridge } from '../src/preload/bridge';
import type { DesktopIpcPort } from '../src/preload/bridge';
import { characterPackResultSchema } from '../src/shared/character-pack-ipc';
import { DESKTOP_IPC } from '../src/shared/protocol';
import { loadInstalledPack } from '../src/renderer/asset-packs/installed-pack';

const fixture = fileURLToPath(new URL('../src/renderer/asset-packs/builtin/aegir-island/', import.meta.url));
let scratch: string;
let userData: string;
let source: string;
let store: InstalledCharacterPacks;

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), 'pet-pack-test-'));
  source = join(scratch, 'source');
  userData = join(scratch, 'user-data');
  await Promise.all([mkdir(join(source, 'assets'), { recursive: true }), mkdir(userData)]);
  await Promise.all([
    cp(join(fixture, 'assets', 'portrait.png'), join(source, 'assets', 'portrait.png')),
    cp(join(fixture, 'manifest.json'), join(source, 'manifest.json')),
  ]);
  store = new InstalledCharacterPacks(userData, '0.0.0');
  await rewriteManifest(manifest => {
    manifest.packVersion = '1.2.0';
    manifest.variants = manifest.variants.filter(variant => variant.renderer === 'static');
    manifest.files = manifest.files.filter(file => file.path === 'assets/portrait.png');
    manifest.actions = { idle: { still: 'idle' } };
  });
});

afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

async function rewriteManifest(update: (manifest: {
  packVersion: string;
  actions: Record<string, Record<string, string>>;
  variants: { renderer: string; entry: string }[];
  license: { owner: string };
  files: { path: string; bytes: number; sha256: string }[];
}) => void): Promise<void> {
  const path = join(source, 'manifest.json');
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  update(manifest);
  await writeFile(path, JSON.stringify(manifest));
}

describe('installed character pack storage', () => {
  test('installs a validated immutable version, reloads it by character and switches to prior versions', async () => {
    expect((await store.list())[0]).toMatchObject({ characterId: 'aegir-island', activeVersion: '1.0.0', installedVersions: [] });
    expect(await store.readActive('aegir-island')).toBeNull();
    const first = await store.prepare(source);
    await store.install(first);
    await store.install(first); // A retry with identical resources is safe.
    await rewriteManifest(manifest => { manifest.packVersion = '1.3.0'; });
    await store.install(await store.prepare(source));

    const restarted = new InstalledCharacterPacks(userData, '0.0.0');
    expect((await restarted.list())[0]).toMatchObject({ activeVersion: '1.3.0', installedVersions: ['1.3.0', '1.2.0'] });
    await restarted.activate({ characterId: 'aegir-island', packVersion: '1.2.0' });
    const asset = await restarted.readActive('aegir-island');
    expect(asset?.manifest.packVersion).toBe('1.2.0');
    expect(asset?.assets).toHaveLength(first.manifest.files.length);
    expect(characterPackResultSchema.safeParse({ ok: true, kind: 'read', pack: asset }).success).toBe(true);
    await restarted.activate({ characterId: 'aegir-island', packVersion: '1.0.0' });
    expect(await restarted.readActive('aegir-island')).toBeNull();
    expect((await restarted.list())[0]?.installedVersions).toEqual(['1.3.0', '1.2.0']);
    expect(await restarted.readActive('aegir-dorm')).toBeNull();
  });

  test('never overwrites a version or switches to an invalid candidate', async () => {
    await store.install(await store.prepare(source));
    await rewriteManifest(manifest => { manifest.license.owner = 'Different author'; });
    await expect(store.install(await store.prepare(source))).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
    await expect(store.activate({ characterId: 'aegir-island', packVersion: '2.0.0' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await store.readActive('aegir-island'))?.manifest.license.owner).not.toBe('Different author');
    await writeFile(join(userData, 'character-packs', 'aegir-island', '1.2.0', 'assets', 'portrait.png'), 'invalid');
    expect(await store.readActive('aegir-island')).toBeNull();
    await expect(store.activate({ characterId: 'aegir-island', packVersion: '1.2.0' })).rejects.toMatchObject({ code: 'INVALID_PACK' });
  });

  test('rejects extra files and out of directory assets', async () => {
    const extra = join(source, 'assets', 'ignored.txt');
    await writeFile(extra, 'extra asset');
    await expect(store.prepare(source)).rejects.toMatchObject({ code: 'INVALID_PACK' });
    await rm(extra);
    await rewriteManifest(manifest => { manifest.files[0]!.path = 'assets/../../other.png'; });
    await expect(store.prepare(source)).rejects.toMatchObject({ code: 'INVALID_PACK' });
  });

  test('rejects a directory junction or symlink even when its contents match expected hashes', async ({ skip }) => {
    const assets = join(source, 'assets');
    const other = join(scratch, 'outside');
    await cp(assets, other, { recursive: true });
    await rm(assets, { recursive: true });
    try { await symlink(other, assets, process.platform === 'win32' ? 'junction' : 'dir'); }
    catch (error) {
      if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') {
        skip('This Windows environment does not permit creating a test junction');
        return;
      }
      throw error;
    }
    await expect(store.prepare(source)).rejects.toMatchObject({ code: 'INVALID_PACK' });
  });

  test('rejects mismatched bytes with the same declared length', async () => {
    const file = join(source, 'assets', 'portrait.png');
    const original = await readFile(file);
    const after = Buffer.from(original);
    after[after.length - 1] = after[after.length - 1]! ^ 1;
    expect(createHash('sha256').update(after).digest('hex')).not.toBe(createHash('sha256').update(original).digest('hex'));
    await writeFile(file, after);
    await expect(store.prepare(source)).rejects.toMatchObject({ code: 'INVALID_PACK' });
  });
});

test('preload exposes separate pathless capabilities and the renderer reads typed data for its own character', async () => {
  await store.install(await store.prepare(source));
  const calls: unknown[][] = [];
  const port: DesktopIpcPort = {
    async invoke(channel, request) {
      calls.push([channel, request]);
      return { ok: true, kind: 'read', pack: await store.readActive('aegir-island') };
    },
    on() {},
    removeListener() {},
  };
  const pet = createPetBridge(port);
  const center = createControlCenterBridge(port);
  expect(pet).not.toHaveProperty('importCharacterPack');
  expect(center).not.toHaveProperty('readCharacterPack');
  expect(await pet.readCharacterPack('assets/../../outside')).toEqual({ ok: false, code: 'INVALID_REQUEST' });
  expect(calls).toEqual([]);
  const resolved = await loadInstalledPack(pet, 'aegir-island', new AbortController().signal);
  expect(resolved?.manifest.packVersion).toBe('1.2.0');
  expect(calls).toEqual([[DESKTOP_IPC.characterPackRequest, { kind: 'read', characterId: 'aegir-island' }]]);
  expect(await pet.readCharacterPack('nova')).toEqual({ ok: false, code: 'INVALID_REQUEST' });
});

test('validates the built-in 3D model and its portrait fallback', async () => {
  const prepared = await store.prepare(fixture);
  expect(prepared.manifest).toMatchObject({ characterId: 'aegir-island', packVersion: '1.0.0' });
  expect(prepared.variants[0]).toMatchObject({ renderer: 'gltf', entry: 'assets/model.glb' });
  expect(prepared.variants[1]).toMatchObject({ renderer: 'static', imageSize: { w: 400, h: 600 } });
  expect(prepared.readAsset('assets/portrait.png')?.byteLength).toBe(prepared.manifest.files.find(file => file.path === 'assets/portrait.png')?.bytes);
  await expect(store.install(prepared)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
});

test('installs a normalized Cubism Editor export and sends verified model data to the sandbox', async () => {
  const exportDir = join(scratch, 'Editor Export');
  const textures = join(exportDir, 'Star.2048');
  const modelPath = join(exportDir, 'Star.model3.json');
  const output = join(scratch, 'aegir-island-1.2.0');
  await mkdir(textures, { recursive: true });
  const moc = Buffer.alloc(64); // This is a pack-transfer fixture, not an SDK-loadable model.
  moc.write('MOC3');
  await Promise.all([
    writeFile(join(exportDir, 'Star.moc3'), moc),
    cp(join(source, 'assets', 'portrait.png'), join(textures, 'Texture.00.png')),
    writeFile(join(exportDir, 'Wave.motion3.json'), JSON.stringify({ Version: 3,
      Meta: { Duration: 1, Fps: 30, CurveCount: 0, TotalSegmentCount: 0, TotalPointCount: 0 }, Curves: [] })),
    writeFile(modelPath, JSON.stringify({ Version: 3, FileReferences: { Moc: 'Star.moc3', Textures: ['Star.2048/Texture.00.png'],
      Motions: { TapBody: [{ File: 'Wave.motion3.json' }] } } })),
  ]);
  const helper = fileURLToPath(new URL('../scripts/prepare-cubism-pack.mjs', import.meta.url));
  execFileSync(process.execPath, [helper, modelPath, output, '1.2.0']);
  await store.install(await store.prepare(output));
  const pet = createPetBridge({
    async invoke() { return { ok: true, kind: 'read', pack: await store.readActive('aegir-island') }; },
    on() {}, removeListener() {},
  });
  const model = await loadInstalledPack(pet, 'aegir-island', new AbortController().signal);
  expect(model?.manifest.packVersion).toBe('1.2.0');
  expect(model?.manifest.actions['tap.body']).toEqual({ live2d: 'tapbody' });
  expect(model?.variants.map(item => item.renderer)).toEqual(['cubism', 'static']);
  expect(model?.variants[0]).toMatchObject({ model: { textures: ['assets/live2d/textures/texture-1.png'] } });
  expect(model?.readAsset('assets/live2d/model.moc3')).toEqual(new Uint8Array(moc));
});

test('ignores any saved legacy appearance at or below the new built-in version', async () => {
  const characterId = 'aegir-island';
  const characterDirectory = join(userData, 'character-packs', characterId);
  const selection = join(characterDirectory, 'active.json');
  for (const packVersion of ['0.9.9', '1.0.0']) {
    await rewriteManifest(manifest => { manifest.packVersion = packVersion; });
    await cp(source, join(characterDirectory, packVersion), { recursive: true });
    await writeFile(selection, JSON.stringify({ characterId, packVersion }));
    expect((await store.list())[0]).toEqual({ characterId, builtinVersion: '1.0.0', activeVersion: '1.0.0', installedVersions: [] });
    expect(await store.readActive(characterId)).toBeNull();
  }
  await expect(store.activate({ characterId, packVersion: '0.9.9' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  expect(await readFile(selection, 'utf8')).toBe(JSON.stringify({ characterId, packVersion: '1.0.0' }));
});

test('retired packs are deleted from the managed store while current packs and other data are kept', async () => {
  const directory = join(userData, 'character-packs');
  for (const id of ['star-singer', 'fluffy-ranger', 'nova']) {
    await cp(source, join(directory, id, '1.2.0'), { recursive: true });
  }
  await store.install(await store.prepare(source));
  const externalFile = join(source, 'assets', 'portrait.png');
  const externalPortrait = await readFile(externalFile);

  await store.removeRetiredPacks();
  await store.removeRetiredPacks();

  expect(await readdir(directory)).toEqual(['aegir-island']);
  expect((await store.list()).map(row => row.characterId)).toEqual(['aegir-island', 'aegir-dorm']);
  expect((await store.readActive('aegir-island'))?.manifest.packVersion).toBe('1.2.0');
  expect(await readFile(externalFile)).toEqual(externalPortrait);
});
