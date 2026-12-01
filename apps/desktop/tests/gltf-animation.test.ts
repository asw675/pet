import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { Box3, BoxGeometry, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial, Object3D, Quaternion, Texture, Vector3 } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadGltfAsset, usePaintedFace } from '../src/renderer/rendering/gltf-asset';
import { prepareGltfAvatar } from '../src/renderer/rendering/gltf-animation';

const idle = { seconds: 0, dt: 0, lookX: 0, lookY: 0, mouth: 0, base: 'idle', still: false };

async function modelBytes(id: string): Promise<ArrayBuffer> {
  const path = new URL('../src/renderer/asset-packs/builtin/' + id + '/assets/model.glb', import.meta.url);
  return new Uint8Array(await readFile(path)).buffer;
}

afterEach(() => vi.unstubAllGlobals());

function mockPngDecoder() {
  const bitmaps = new Set<{ width: number; height: number; close(): void }>();
  vi.stubGlobal('self', globalThis);
  vi.stubGlobal('createImageBitmap', async (blob: Blob, options?: ImageBitmapOptions) => {
    const header = new DataView(await blob.arrayBuffer());
    const bitmap = { width: options?.resizeWidth ?? header.getUint32(16), height: options?.resizeHeight ?? header.getUint32(20),
      close() { bitmaps.delete(bitmap); } };
    bitmaps.add(bitmap);
    return bitmap;
  });
  return bitmaps;
}

describe('embedded GLB avatar', () => {
  it('preserves the original GF2 iris and hides only its unsupported eye passes', () => {
    const source = new Group();
    const geometry = new BoxGeometry();
    const map = new Texture();
    const material = (name: string) => new MeshStandardMaterial({ name, map });
    const core = new Mesh(geometry, material('c_Test_L_eyenew'));
    const shade = new Mesh(geometry, material('c_Test_eyenewmul'));
    const shine = new Mesh(geometry, material('c_Test_eyenewadd'));
    const glasses = new Mesh(geometry, material('c_Test_glass_ubertrans'));
    source.add(core, shade, shine, glasses);
    usePaintedFace(source, true);
    expect(core.material).toBeInstanceOf(MeshBasicMaterial);
    expect(core.material.map).toBe(map);
    expect(shade.visible).toBe(false);
    expect(shine.visible).toBe(false);
    expect(glasses.material).toMatchObject({ transparent: true, opacity: .35, depthWrite: false });

    const overlayOnly = new Group();
    const accessory = new Mesh(geometry, material('c_Test_eyenewadd'));
    overlayOnly.add(accessory);
    usePaintedFace(overlayOnly, true);
    expect(accessory.visible).toBe(true);
  });

  it('tracks a GF2 sole relative to the fitted floor and rejects idle poses outside the frame', () => {
    const source = new Group();
    const body = new Mesh(new BoxGeometry(1, 2, 1));
    body.position.y = 1;
    const foot = new Object3D();
    foot.name = 'Toes_L';
    foot.position.y = .08;
    source.add(body, foot);
    const rig = prepareGltfAvatar(source, { girlsFrontline2: true });
    expect(rig.footFloor()).toBeCloseTo(0);
    expect(rig.idleFits()).toBe(true);
    source.position.y = -.45;
    expect(rig.footFloor()).toBeCloseTo(-.45);
    expect(rig.idleFits()).toBe(false);
  });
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
    const bitmaps = mockPngDecoder();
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

  const jinxiLibrary = new URL('../model-library/jinxi/', import.meta.url);
  it.skipIf(!existsSync(jinxiLibrary)).each(['wuwa-10011', 'wuwa-20011'])(
    'animates distinct gestures, loose hair and cloth on the original Jinxi %s rig', async outfitId => {
      mockPngDecoder();
      const bytes = new Uint8Array(await readFile(new URL(outfitId + '/model.glb', jinxiLibrary)));
      const asset = await loadGltfAsset(bytes.buffer, new AbortController().signal);
      try {
        const rig = prepareGltfAvatar(asset.model, { idleDetails: true });
        const joint = (name: string) => asset.model.getObjectByName(name)!;
        const position = (name: string) => joint(name).getWorldPosition(new Vector3());
        const orientation = (name: string) => joint(name).getWorldQuaternion(new Quaternion());
        const gesture = (name: string, progress: number) => rig.animate({ ...idle, base: name, action: { name, progress } });
        const hand = 'Bip001RHand', head = 'Bip001Head', spine = 'Bip001Spine1', foot = 'Bip001LFoot';
        const restHand = position(hand), restHead = position(head), restFoot = position(foot);
        const restHeadRotation = orientation(head), restSpineRotation = orientation(spine);
        const hair = joint('Bone_Hair001_L'), skirt = joint('Bone_Skirt001_L');
        const restHair = hair.quaternion.clone(), restSkirt = skirt.quaternion.clone();

        gesture('wave', 0.40);
        const raisedHand = position(hand);
        expect(raisedHand.y).toBeGreaterThan(restHead.y);
        gesture('wave', 0.58);
        expect(Math.abs(position(hand).x - raisedHand.x)).toBeGreaterThan(0.05);
        expect(position(foot).distanceTo(restFoot)).toBeLessThan(0.001);
        gesture('nod', 0.25);
        expect(orientation(head).angleTo(restHeadRotation)).toBeGreaterThan(0.35);
        expect(orientation(spine).angleTo(restSpineRotation)).toBeLessThan(0.001);
        gesture('bow', 0.5);
        expect(position(head).z - restHead.z).toBeGreaterThan(0.20);
        expect(restHead.y - position(head).y).toBeGreaterThan(0.05);
        gesture('look-around', 0.25);
        const lookLeft = orientation(head);
        gesture('look-around', 0.75);
        expect(orientation(head).angleTo(lookLeft)).toBeGreaterThan(1);
        gesture('wave', 1);
        expect(position(hand).distanceTo(restHand)).toBeLessThan(0.001);

        rig.animate({ ...idle, seconds: 1, dt: 1 });
        expect(orientation(head).angleTo(restHeadRotation)).toBeGreaterThan(0.18);
        expect(hair.quaternion.angleTo(restHair)).toBeGreaterThan(0.02);
        expect(skirt.quaternion.angleTo(restSkirt)).toBeGreaterThan(0.01);
        rig.animate({ ...idle, seconds: 1, dt: 1, still: true, action: { name: 'wave', progress: 0.5 } });
        expect(position(hand).distanceTo(restHand)).toBeLessThan(0.001);
        expect(hair.quaternion.angleTo(restHair)).toBeLessThan(0.001);
        expect(skirt.quaternion.angleTo(restSkirt)).toBeLessThan(0.001);
      } finally {
        asset.dispose();
      }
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
