import { readFile } from 'node:fs/promises';
import { Box3, BoxGeometry, Group, Mesh, MeshBasicMaterial, Vector3 } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadGltfAsset } from '../src/renderer/rendering/gltf-asset';
import { prepareGltfAvatar } from '../src/renderer/rendering/gltf-animation';

const idle = { seconds: 0, dt: 0, lookX: 0, lookY: 0, mouth: 0, base: 'idle', still: false };

async function modelBytes(id: string): Promise<ArrayBuffer> {
  const path = new URL('../src/renderer/asset-packs/builtin/' + id + '/assets/model.glb', import.meta.url);
  return new Uint8Array(await readFile(path)).buffer;
}

afterEach(() => vi.unstubAllGlobals());

describe('embedded GLB avatar', () => {
  it('fits and animates an export with no humanoid rig', () => {
    const source = new Group();
    const geometry = new BoxGeometry(1, 2, 1);
    const material = new MeshBasicMaterial();
    source.add(new Mesh(geometry, material));
    try {
      const rig = prepareGltfAvatar(source);
      const bounds = new Box3().setFromObject(rig.avatar, true);
      expect(bounds.min.y).toBeCloseTo(0);
      expect(bounds.max.y).toBeCloseTo(2);
      rig.animate({ ...idle, seconds: .5, dt: .1, lookX: .8, action: { name: 'tap.head', progress: .5 } });
      expect(source.getWorldPosition(new Vector3()).x).not.toBe(0);
    } finally {
      geometry.dispose();
      material.dispose();
    }
  });
  it.each([['aegir-island', 5], ['aegir-dorm', 6]] as const)('animates the supplied %s skeleton and face', async (id, imageCount) => {
    const bitmaps = new Set<{ width: number; height: number; close(): void }>();
    vi.stubGlobal('self', globalThis);
    vi.stubGlobal('createImageBitmap', async (blob: Blob, options?: ImageBitmapOptions) => {
      const header = new DataView(await blob.arrayBuffer());
      const bitmap = { width: options?.resizeWidth ?? header.getUint32(16), height: options?.resizeHeight ?? header.getUint32(20),
        close() { bitmaps.delete(bitmap); } };
      bitmaps.add(bitmap);
      return bitmap;
    });
    const asset = await loadGltfAsset(await modelBytes(id), new AbortController().signal);
    try {
      const rig = prepareGltfAvatar(asset.model);
      const head = asset.model.getObjectByName('Bip001_Head')!;
      const arm = asset.model.getObjectByName('Bip001_L_UpperArm')!;
      const foot = asset.model.getObjectByName('Bip001_L_Foot')!;
      expect(head && arm && foot).toBeTruthy();
      expect(bitmaps.size).toBe(imageCount);
      expect([...bitmaps].every(bitmap => bitmap.width <= 1024 && bitmap.height <= 1024)).toBe(true);

      rig.avatar.updateMatrixWorld(true);
      const restingBounds = new Box3().setFromObject(rig.avatar, true);
      expect(restingBounds.min.y).toBeCloseTo(0, 4);
      expect(restingBounds.min.x).toBeCloseTo(-restingBounds.max.x, 4);
      const restingHead = head.quaternion.clone();
      const restingArm = arm.quaternion.clone();
      const restingFoot = foot.getWorldPosition(new Vector3());
      const faceWeight = (...names: string[]) => {
        let greatest = 0;
        asset.model.traverse(object => {
          if (!(object instanceof Mesh) || !object.morphTargetDictionary || !object.morphTargetInfluences) return;
          for (const name of names) greatest = Math.max(greatest, object.morphTargetInfluences[object.morphTargetDictionary[name] ?? -1] ?? 0);
        });
        return greatest;
      };

      rig.animate({ ...idle, seconds: 1, dt: 0.1, lookX: 0.8, mouth: 0.9 });
      expect(head.quaternion.angleTo(restingHead)).toBeGreaterThan(0.2);
      expect(faceWeight('mouth_a', 'mouth_m_open')).toBeGreaterThan(0.6);
      rig.animate({ ...idle, seconds: 3.78, dt: 0.1 });
      expect(faceWeight('eye_l_blink', 'eye_l_close')).toBeGreaterThan(0.9);
      rig.animate({ ...idle, seconds: 0.75, dt: 1, base: 'walk' });
      expect(foot.getWorldPosition(new Vector3()).distanceTo(restingFoot)).toBeGreaterThan(0.05);
      rig.animate({ ...idle, dt: 1, base: 'sleep' });
      expect(faceWeight('eye_l_blink', 'eye_l_close')).toBeGreaterThan(0.9);
      rig.animate({ ...idle, dt: 1, action: { name: 'wake', progress: 0.5 } });
      expect(arm.quaternion.angleTo(restingArm)).toBeGreaterThan(0.4);
      expect(faceWeight('mouth_a', 'mouth_m_open')).toBeGreaterThan(0.55);
    } finally {
      asset.dispose();
    }
    expect(bitmaps.size).toBe(0);
  });

  it('cancels an unfinished decoder and closes every bitmap that arrives late', async () => {
    let begin!: () => void, finish!: () => void;
    const started = new Promise<void>(resolve => { begin = resolve; });
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const close = vi.fn();
    const decode = vi.fn(async () => { begin(); await pending; return { close }; });
    vi.stubGlobal('self', globalThis);
    vi.stubGlobal('createImageBitmap', decode);
    const controller = new AbortController();
    const parsing = loadGltfAsset(await modelBytes('aegir-island'), controller.signal);
    await started;
    controller.abort();
    await expect(parsing).rejects.toMatchObject({ name: 'AbortError' });
    finish();
    await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(decode.mock.calls.length));
  });
});
