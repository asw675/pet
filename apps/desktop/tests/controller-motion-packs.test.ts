import { readFileSync } from 'node:fs';
import { crc32, gunzipSync } from 'node:zlib';
import { Quaternion } from 'three';
import { expect, it } from 'vitest';
import type { SourceMotionData } from '../src/renderer/rendering/source-motions';
import controllers from '../src/renderer/asset-packs/model-motions/island-controllers.json';
import dormControllers from '../src/renderer/asset-packs/model-motions/dorm-controllers.json';

function readPack(family: string): SourceMotionData {
  const file = new URL('../src/renderer/asset-packs/model-motions/' + family + '.motion', import.meta.url);
  return JSON.parse(gunzipSync(readFileSync(file)).toString('utf8')) as SourceMotionData;
}

it('offers the greeting that the original controller references for each island outfit', () => {
  const family = controllers['aegir/island-00'];
  expect(controllers['aegir/island-01']).toBe(family);
  expect(controllers['aegir/island-02']).toBe(family);
  const aegir = readPack(family);
  expect(aegir).toHaveProperty('01_01_hi_01');
  expect(aegir).not.toHaveProperty('01_01_hi_02');
  expect(aegir).not.toHaveProperty('02_01_hi_01');
  const variant = readPack(controllers['island-1001/island-00']);
  expect(variant).toHaveProperty('01_01_hi_02');
  expect(variant).not.toHaveProperty('01_01_hi_01');
  expect(readPack(controllers['commander/island-00'])).toHaveProperty('02_01_hi_01');
});

it('preserves the source upper-arm turn in the greeting and the stride in both thighs', () => {
  const pack = readPack(controllers['aegir/island-00']);
  const pelvis = 'all/Bip001/Bip001 Pelvis';
  const spine = pelvis + '/Bip001 Spine/Bip001 Spine1';
  function excursionDegrees(action: string, path: string): number {
    const part = pack[action]![0]!;
    const track = part.paths.indexOf(crc32(path));
    expect(track, path).toBeGreaterThanOrEqual(0);
    const samples = Buffer.from(part.samples, 'base64');
    const quaternionAt = (frame: number) => {
      const offset = (track * part.frames + frame) * 8;
      const component = (index: number) => samples.readInt16LE(offset + index * 2) / 32767;
      return new Quaternion(component(0), component(1), component(2), component(3)).normalize();
    };
    const start = quaternionAt(0);
    return Math.max(...Array.from({ length: part.frames }, (_, frame) =>
      start.angleTo(quaternionAt(frame)) * 180 / Math.PI));
  }
  expect(excursionDegrees('01_01_hi_01', spine + '/Bip001 L Clavicle/Bip001 L UpperArm')).toBeCloseTo(69, -1);
  expect(excursionDegrees('01_01_walk_01', pelvis + '/Bip001 L Thigh')).toBeGreaterThan(45);
  expect(excursionDegrees('01_01_walk_01', pelvis + '/Bip001 R Thigh')).toBeGreaterThan(45);
});

it('keeps original dorm expressions independent from the body performances', () => {
  const standard = readPack(dormControllers['aegir/dorm-noshoes']);
  expect(standard['happy_01']?.every(part => part.paths.length > 0 && !part.face)).toBe(true);
  const happy = standard['face_happy']!;
  expect(happy.map(part => part.clips[0]?.toLowerCase())).toEqual(['face_happy_start', 'face_happy_loop', 'face_happy_end']);
  for (const part of happy) {
    expect(part.paths).toHaveLength(0);
    expect(part.face?.targets.length).toBeGreaterThan(0);
    expect(Buffer.from(part.face!.samples, 'base64')).toHaveLength(part.face!.frames * part.face!.targets.length);
  }
});

it('keeps the costume override for every phase of Aegir’s talking state', () => {
  const bunny = readPack(dormControllers['aegir/dorm-bunny']);
  expect(bunny['bunny_talk_01']?.map(part => part.clips[0]?.toLowerCase())).toEqual([
    'bunny_stare_01-start', 'bunny_stare_01-loop', 'bunny_talk_01-end',
  ]);
  expect(bunny['bunny_stare_01']?.at(-1)?.clips[0]?.toLowerCase()).toBe('bunny_stare_01-end');
});
