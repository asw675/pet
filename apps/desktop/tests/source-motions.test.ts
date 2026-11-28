import { Bone, Group, Mesh, Object3D, Quaternion, Vector3 } from 'three';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { associateSourceMotions, createSourceMotionLoader, mapSourceFace, mapSourceJoints, SourceMotionPlayer } from '../src/renderer/rendering/source-motions';
import { makeSpriteTestPack } from './fixtures/sprite-pack';

describe('shared outfit motion libraries', () => {
  const prefix = '../asset-packs/model-motions/';
  const url = 'data:application/octet-stream;base64,' + gzipSync('{}').toString('base64');

  it('shares the pending and decoded library for related outfits and evicts it when a different family loads', async () => {
    const pack = await makeSpriteTestPack('fluffy-ranger');
    const first = associateSourceMotions({ ...pack }, 'island');
    const second = associateSourceMotions({ ...pack }, 'island');
    const bunny = associateSourceMotions({ ...pack }, 'dorm-bunny');
    const readIsland = vi.fn(async () => url);
    const load = createSourceMotionLoader({
      [prefix + 'island.motion']: readIsland, [prefix + 'dorm-bunny.motion']: async () => url,
    });
    const [a, b] = await Promise.all([load(first), load(second)]);
    expect(a?.data).toBe(b?.data);
    expect((await load(first))?.data).toBe(a?.data);
    expect(readIsland).toHaveBeenCalledOnce();
    expect((await load(bunny))?.preferBunny).toBe(true);
    expect((await load(second))?.data).not.toBe(a?.data);
    expect(readIsland).toHaveBeenCalledTimes(2);
  });

  it('retries failed loads and ignores a late failure from an evicted library', async () => {
    const pack = await makeSpriteTestPack('fluffy-ranger');
    const a = associateSourceMotions({ ...pack }, 'a');
    const b = associateSourceMotions({ ...pack }, 'b');
    let fail!: (error: Error) => void;
    const pending = new Promise<string>((_, reject) => { fail = reject; });
    const readA = vi.fn(async () => url).mockReturnValueOnce(pending).mockRejectedValueOnce(new Error('retry'));
    const readB = vi.fn(async () => url);
    const load = createSourceMotionLoader({ [prefix + 'a.motion']: readA, [prefix + 'b.motion']: readB });
    const old = load(a);
    const latest = await load(b);
    fail(new Error('old load'));
    await expect(old).rejects.toThrow('old load');
    expect((await load(b))?.data).toBe(latest?.data);
    expect(readB).toHaveBeenCalledOnce();
    await expect(load(a)).rejects.toThrow('retry');
    expect((await load(a))?.data).toEqual({});
    expect(readA).toHaveBeenCalledTimes(3);
  });
});

describe('Unity source motions', () => {
  it('hashes unsanitized hierarchy names and excludes non-bones and ambiguous paths', () => {
    const a = new Bone();
    const b = new Bone();
    const joints = mapSourceJoints([
      { name: 'source A', children: [2] }, { name: 'source B', children: [3] },
      { name: 'Bip001 Head' }, { name: 'Bip001 Head' },
    ], new Map([[2, a], [3, b]]));
    expect([...joints.values()]).toEqual([a, b]);
    expect(joints.size).toBe(2); // The bare name hashes to an ambiguous path.
  });

  it('matches layers, samples halfway between source frames, and restores the regular pose', () => {
    const joints = new Map(Array.from({ length: 4 }, (_, i) => [i + 1, new Bone()]));
    const samples = Buffer.alloc(4 * 2 * 8);
    for (let i = 0; i < 4; i++) {
      samples.writeInt16LE(32767, i * 16 + 6);
      samples.writeInt16LE(32767, i * 16 + 8);
    }
    const part = { duration: 1, frames: 2, paths: [...joints.keys()],
      samples: samples.toString('base64'), clips: ['original'] };
    const player = new SourceMotionPlayer({
      '01_01_walk_01': [part], '01_01_hi_01': [{ ...part, paths: [1, 2, 3, 9] }],
    }, joints, false);
    expect([...player.motions.keys()]).toEqual(['source.01_01_walk_01']);
    expect(player.motionFor('walk')).toBe('source.01_01_walk_01');
    player.pose(player.motionFor('walk')!, 0.5, 1);
    for (const joint of joints.values()) {
      expect(joint.quaternion.x).toBeCloseTo(Math.SQRT1_2);
      expect(joint.quaternion.w).toBeCloseTo(Math.SQRT1_2);
    }
    player.restore();
    for (const joint of joints.values()) expect(joint.quaternion.equals(new Quaternion())).toBe(true);
  });

  it('animates a non-weighted upper arm and drives the hand in world space', () => {
    const root = new Group();
    const upperArm = new Object3D();
    const forearm = new Bone();
    const hand = new Bone();
    const ornament = new Object3D();
    const mesh = new Mesh();
    root.add(upperArm, ornament, mesh);
    upperArm.add(forearm);
    forearm.add(hand);
    forearm.position.x = 1;
    hand.position.x = 1;
    const instances = [root, upperArm, forearm, hand, ornament, mesh];
    const jointMap = mapSourceJoints([
      { name: 'all', children: [1, 4, 5] }, { name: 'Bip001 R UpperArm', children: [2] },
      { name: 'Bip001 R Forearm', children: [3] }, { name: 'Bip001 R Hand' },
      { name: 'ornament' }, { name: 'bodyMesh' },
    ], new Map(instances.map((instance, index) => [index, instance])));
    expect(new Set(jointMap.values())).toEqual(new Set([root, upperArm, forearm, hand]));
    const paths = [root, upperArm, forearm, hand].map(target => [...jointMap].find(([, joint]) => joint === target)![0]);
    const samples = Buffer.alloc(paths.length * 16);
    for (let i = 0; i < paths.length; i++) {
      samples.writeInt16LE(32767, i * 16 + 6);
      samples.writeInt16LE(32767, i * 16 + 14);
    }
    samples.writeInt16LE(23170, 16 + 12);
    samples.writeInt16LE(23170, 16 + 14);
    const part = { duration: 1, frames: 2, paths, samples: samples.toString('base64'), clips: ['hi'] };
    const player = new SourceMotionPlayer({ hi: [part] }, jointMap, false);
    player.pose('source.hi', 1, 1);
    const position = hand.getWorldPosition(new Vector3());
    expect(position.x).toBeCloseTo(0);
    expect(position.y).toBeCloseTo(2);
    player.restore();
    expect(hand.getWorldPosition(position).x).toBeCloseTo(2);
  });

  it('lists all referenced controller states and prefers the outfit-specific idle automatically', () => {
    const joints = new Map(Array.from({ length: 4 }, (_, i) => [i, new Bone()]));
    const part = { duration: 1, frames: 2, paths: [...joints.keys()], samples: '', clips: ['sample'] };
    const data = { idle: [part], bunny_idle: [part], nod_01: [part], bunny_nod_01: [part], talk_01: [part] };
    const player = new SourceMotionPlayer(data, joints, true);
    expect([...player.motions.keys()]).toEqual(['source.idle', 'source.bunny_idle', 'source.nod_01', 'source.bunny_nod_01', 'source.talk_01']);
    expect(player.motionFor('idle')).toBe('source.bunny_idle');
  });

  it('anchors local root travel to the first phase, interpolates, and restores the outfit position', () => {
    const joints = new Map(Array.from({ length: 4 }, (_, index) => [index, new Bone()]));
    const root = joints.get(0)!;
    root.position.set(3, 5, 7);
    const rotations = Buffer.alloc(64);
    for (let i = 0; i < 8; i++) rotations.writeInt16LE(32767, i * 8 + 6);
    function phase(y: number) {
      const positions = Buffer.alloc(24);
      positions.writeFloatLE(10, 0);
      positions.writeFloatLE(y, 4);
      positions.writeFloatLE(10, 12);
      positions.writeFloatLE(y + 2, 16);
      return { duration: 1, frames: 2, paths: [...joints.keys()], samples: rotations.toString('base64'),
        clips: ['jump'], translations: { paths: [0], samples: positions.toString('base64') } };
    }
    const player = new SourceMotionPlayer({ jump: [phase(20), phase(22)] }, joints, false);
    for (const [time, weight, expectedY] of [[0, 1, 5], [0.5, 1, 6], [1.5, 1, 8], [1.5, 0.5, 6.5]] as const) {
      player.pose('source.jump', time, weight);
      expect(root.position.toArray()).toEqual([3, expectedY, 7]);
      player.restore();
      expect(root.position.toArray()).toEqual([3, 5, 7]);
    }
  });

  it('uses the original personality 02 controller for automatic island actions', () => {
    const joints = new Map(Array.from({ length: 4 }, (_, i) => [i, new Bone()]));
    const part = { duration: 1, frames: 2, paths: [...joints.keys()], samples: '', clips: [] };
    const names = ['01_01_idle_02', '01_01_walk_02', '01_01_talk_02', '01_01_hi_02',
      '01_03_happy_02', '01_01_clap_02', '01_03_amaze_02'];
    const player = new SourceMotionPlayer(Object.fromEntries(names.map(name => [name, [part]])), joints, false);
    expect(['idle', 'walk', 'talk', 'tap.head', 'happy', 'celebrate', 'tap.body'].map(key => player.motionFor(key)))
      .toEqual(names.map(name => 'source.' + name));
  });

  it('uses named dorm default states and ignores scene-specific idle clips', () => {
    const joints = new Map(Array.from({ length: 4 }, (_, i) => [i, new Bone()]));
    const part = { duration: 1, frames: 2, paths: [...joints.keys()], samples: '', clips: [] };
    for (const name of ['ggx_idle_01', 'xc_idle_01', 'ab_idle_01', 'nd_zhan_idle_01', 'idle_01']) {
      const player = new SourceMotionPlayer({ xc1_idle: [part], [name]: [part], ggx_hello_01: [part] }, joints, false);
      expect(player.motionFor('idle')).toBe('source.' + name);
      expect(player.motionFor('tap.head')).toBe('source.ggx_hello_01');
    }
  });

  it('samples source facial shapes on their own clock and preserves live speech across split primitives', () => {
    const model = new Group();
    const face = new Group();
    face.name = 'face';
    const meshes = [new Mesh(), new Mesh(), new Mesh()];
    for (const mesh of meshes) {
      mesh.morphTargetDictionary = { eyebrow_l_up: 0, mouth_a: 1 };
      mesh.morphTargetInfluences = [0.1, 0];
    }
    model.add(face, meshes[2]!);
    face.add(meshes[0]!, meshes[1]!);
    const joints = new Map(Array.from({ length: 4 }, (_, i) => [i, new Bone()]));
    const rotations = Buffer.alloc(64);
    for (let i = 0; i < 8; i++) rotations.writeInt16LE(32767, i * 8 + 6);
    rotations.writeInt16LE(32767, 8);
    rotations.writeInt16LE(0, 14);
    const idle = { duration: 1, frames: 2, paths: [...joints.keys()], samples: rotations.toString('base64'), clips: ['idle'] };
    const expression = { duration: 1, frames: 2, paths: [], samples: '', clips: ['Face_happy'],
      face: { targets: [547538220, 445816173], duration: 0.5, frames: 2, samples: Buffer.from([0, 255, 0, 0]).toString('base64') } };
    const data = { idle: [idle], face_happy_01: [expression] };
    expect(new SourceMotionPlayer(data, joints, false).motionFor('source.face_happy_01')).toBeUndefined();
    const player = new SourceMotionPlayer(data, joints, false, mapSourceFace(model));
    expect(player.motions.get('source.face_happy_01')?.faceOnly).toBe(true);
    expect(player.motionFor('happy')).toBeUndefined();
    for (const mesh of meshes) mesh.morphTargetInfluences![1] = 0.6;
    for (const [time, weight, eyebrow] of [[0.25, 1, 0.5], [0.75, 1, 1], [0.25, 0.5, 0.3]] as const) {
      player.pose('source.idle', 0.5, 1);
      player.pose('source.face_happy_01', time, weight);
      expect(joints.get(0)!.quaternion.x).toBeCloseTo(Math.SQRT1_2);
      for (const mesh of meshes.slice(0, 2)) {
        expect(mesh.morphTargetInfluences![0]).toBeCloseTo(eyebrow);
        expect(mesh.morphTargetInfluences![1]).toBeCloseTo(0.6);
      }
      expect(meshes[2]!.morphTargetInfluences![0]).toBe(0.1);
      player.restore();
      for (const mesh of meshes) expect(mesh.morphTargetInfluences).toEqual([0.1, 0.6]);
    }
    const overshoot = { ...expression, face: { ...expression.face, min: -0.2, max: 1.092 } };
    const wide = new SourceMotionPlayer({ face_angry: [overshoot] }, joints, false, mapSourceFace(model));
    for (const [time, expected] of [[0, -0.2], [0.5, 1.092]] as const) {
      wide.pose('source.face_angry', time, 1);
      expect(meshes[0]!.morphTargetInfluences![0]).toBeCloseTo(expected);
      wide.restore();
    }
  });
});
