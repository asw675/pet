import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { Bone } from 'three';
import { describe, expect, it } from 'vitest';
import { categoryOnOpen, groupMenuMotions } from '../src/renderer/pet/motion-picker';
import { createGltfActions, desktopGestures } from '../src/renderer/rendering/gltf-actions';
import { SourceMotionPlayer } from '../src/renderer/rendering/source-motions';
import { IdleMotion } from '../src/renderer/rendering/idle-motion';

describe('pet motion picker', () => {
  it('plays every enabled gesture by semantic ID and can replay or interrupt it', async () => {
    const manifest = Object.fromEntries(desktopGestures.map(({ id, name }) => [id, { model: name }]));
    const { actions, menuMotions } = createGltfActions(manifest, 'model');
    expect(groupMenuMotions(menuMotions).universal.map(row => row.label))
      .toEqual(['挥手', '点头', '左右张望', '鞠躬', '原地踏步', '伸懒腰', '摇摇头', '歪头好奇', '耸肩摊手', '举手欢呼', '侧身探看', '抬手致意']);
    expect(createGltfActions(manifest, 'still').menuMotions).toEqual([]);
    const play = (semanticId: string, requestId: string) => actions.play({ semanticId, requestId, loop: false, priority: 10, blendMs: 0 });
    const first = play('gesture.wave', 'first');
    actions.tick(.8);
    const next = play('gesture.wave', 'replay');
    await expect(first).resolves.toMatchObject({ status: 'interrupted' });
    expect(actions.current).toMatchObject({ clipId: 'wave', elapsedInFrameMs: 0 });
    for (const { id, name } of menuMotions) {
      const result = play(id, id);
      expect(actions.current).toMatchObject({ clipId: name });
      actions.tick(3);
      await expect(result).resolves.toMatchObject({ status: 'completed' });
      expect(actions.current).toMatchObject({ clipId: 'idle', requestId: null });
    }
    await expect(next).resolves.toMatchObject({ status: 'interrupted' });
  });

  it('separates bound borrowed clips from desktop gestures and never uses them for automatic actions', async () => {
    const joints = new Map(Array.from({ length: 4 }, (_, index) => [index, new Bone()]));
    const part = { duration: 1.6, frames: 2, paths: [...joints.keys()], samples: '', clips: ['donor_walk'] };
    const player = new SourceMotionPlayer({ 'donor.walk': [part], unbound: [{ ...part, paths: [9] }] }, joints, false);
    const options = { 'donor.walk': { label: '散步', borrowedFrom: '供体角色' }, unbound: { label: '跑步', borrowedFrom: '供体角色' } };
    const { actions, menuMotions } = createGltfActions({ 'gesture.wave': { model: 'wave' }, walk: { model: 'walk' } },
      'model', undefined, { player, options });
    const groups = groupMenuMotions(menuMotions);
    expect(groups.universal.map(row => row.id)).toEqual(['gesture.wave']);
    expect(groups.borrowed).toEqual([{ id: 'borrowed.donor.walk', name: 'donor.walk', ...options['donor.walk'] }]);
    expect(categoryOnOpen(groups, 'borrowed.donor.walk', 'body')).toBe('borrowed');
    actions.setBaseAction('walk');
    const playing = actions.play({ semanticId: 'borrowed.donor.walk', requestId: 'choice', loop: false, priority: 10, blendMs: 0 });
    actions.tick(1.5);
    expect(actions.current).toMatchObject({ clipId: 'borrowed.donor.walk', elapsedInFrameMs: 1500 });
    actions.tick(.2);
    await expect(playing).resolves.toMatchObject({ status: 'completed' });
    expect(actions.current).toMatchObject({ clipId: 'walk', requestId: null });
  });

  it('schedules idle gestures without repeating them or selecting locomotion or borrowed motions', () => {
    const clock = new IdleMotion(() => 0);
    const options = [
      { id: 'gesture.walk', name: 'walk', category: 'universal' as const },
      { id: 'gesture.nod', name: 'nod', category: 'universal' as const },
      { id: 'gesture.wave', name: 'wave', category: 'universal' as const },
      { id: 'borrowed.wave', name: 'wave', borrowedFrom: 'other' },
    ];
    expect(clock.tick(44, options)).toBeUndefined();
    expect(clock.tick(1, options)).toBe('gesture.nod');
    expect(clock.tick(45, options)).toBe('gesture.wave');
    clock.tick(30, options);
    clock.reset();
    expect(clock.tick(15, options)).toBeUndefined();
  });

  it('keeps every real Aegir dorm motion selectable in its own category', () => {
    const pack = new URL('../src/renderer/asset-packs/model-motions/aegir-dorm.motion', import.meta.url);
    const motions = Object.keys(JSON.parse(gunzipSync(readFileSync(pack)).toString('utf8')) as object)
      .map(name => ({ id: 'source.' + name, name }));
    const groups = groupMenuMotions(motions);
    expect(groups.body).toHaveLength(17);
    expect(groups.face).toHaveLength(10);
    expect(groups.face.find(row => row.id === 'source.face_happy')?.label).toBe('开心');
    for (const rows of Object.values(groups)) {
      expect(new Set(rows.map(row => row.label)).size).toBe(rows.length);
    }
    expect([...groups.body, ...groups.face].map(row => row.id).sort()).toEqual(motions.map(row => row.id).sort());
    expect(categoryOnOpen(groups, 'source.face_happy', 'body')).toBe('face');
    expect(categoryOnOpen(groups, 'source.idle_01', 'face')).toBe('body');
    expect(categoryOnOpen(groups, undefined, 'face')).toBe('face');
  });

  it('numbers same-name selections within a category and preserves override details', () => {
    const groups = groupMenuMotions([
      { id: 'a', name: 'talk_01' }, { id: 'b', name: 'talk_02' },
      { id: 'c', name: 'bunny_talk_01', clipName: 'bunny_stare_01' },
      { id: 'd', name: 'test_unknown' }, { id: 'e', name: 'face_test' },
    ]);
    expect(groups.body.map(row => row.label)).toEqual(['说话 1', '说话 2', '说话（注视）', '动作']);
    expect(groups.face.map(row => row.label)).toEqual(['表情']);
    expect(groups.body[3]?.name).toBe('test_unknown');
  });

  it('opens an available category after the old outfit or selection disappears', () => {
    const body = groupMenuMotions([{ id: 'walk', name: 'walk_01' }]);
    expect(categoryOnOpen(body, 'source.face_happy', 'face')).toBe('body');
    const face = groupMenuMotions([{ id: 'face', name: 'face_smile' }]);
    expect(categoryOnOpen(face, undefined, 'body')).toBe('face');
  });
});
