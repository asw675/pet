import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { categoryOnOpen, groupMenuMotions } from '../src/renderer/pet/motion-picker';

describe('pet motion picker', () => {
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
