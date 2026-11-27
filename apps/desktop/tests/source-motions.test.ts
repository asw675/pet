import { Bone, Quaternion } from 'three';
import { describe, expect, it } from 'vitest';
import { mapSourceJoints, SourceMotionPlayer } from '../src/renderer/rendering/source-motions';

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
});
