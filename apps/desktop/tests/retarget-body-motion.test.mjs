import { readFileSync } from 'node:fs';
import { Group, Matrix4, Quaternion, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { bindBodyRetarget } from '../scripts/retarget-body-motion.mjs';

// Only the hierarchy and node transforms are needed by the offline baker.
function loadSkeleton() {
  const bytes = readFileSync(new URL('../src/renderer/asset-packs/builtin/aegir-dorm/assets/model.glb', import.meta.url));
  const json = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
  const nodes = json.nodes.map(raw => {
    const object = new Group();
    object.name = raw.name ?? '';
    if (raw.matrix) new Matrix4().fromArray(raw.matrix).decompose(object.position, object.quaternion, object.scale);
    if (raw.translation) object.position.fromArray(raw.translation);
    if (raw.rotation) object.quaternion.fromArray(raw.rotation);
    if (raw.scale) object.scale.fromArray(raw.scale);
    return object;
  });
  json.nodes.forEach((raw, index) => raw.children?.forEach(child => nodes[index].add(nodes[child])));
  const root = new Group();
  for (const index of json.scenes[json.scene].nodes) root.add(nodes[index]);
  return { root, joints: new Map(nodes.entries()) };
}

it('retargets body rotations across different headings, bind axes and proportions without duplicating parent motion', () => {
  const donor = loadSkeleton(), target = loadSkeleton();
  target.root.rotation.y = 1.2;
  target.root.scale.setScalar(1.4);
  target.root.position.set(2, -1, 3);
  const forearm = target.root.getObjectByName('Bip001 R Forearm');
  const authoredRoll = 0.37;
  forearm.rotateOnAxis(target.root.getObjectByName('Bip001 R Hand').position.clone().normalize(), authoredRoll);
  const binding = bindBodyRetarget(donor.root, target.root, target.joints);
  const bone = (root, name) => root.getObjectByName('Bip001 ' + name);
  const world = object => object.getWorldQuaternion(new Quaternion()).normalize();
  const sourceRest = world(bone(donor.root, 'R Forearm'));
  const targetRest = world(forearm), localRest = forearm.quaternion.clone().normalize();
  const leftRest = world(bone(target.root, 'L Hand'));
  const originalLength = forearm.position.length();
  const originalHips = bone(target.root, 'Pelvis').position.clone();
  binding.sample();
  expect(forearm.quaternion.angleTo(localRest)).toBeLessThan(2e-5);
  expect(new Set(binding.tracks.map(track => track.path)).size).toBe(22);
  expect(binding.tracks.map(track => track.label)).not.toContain('Face');

  const sourceArm = bone(donor.root, 'R UpperArm'), sourceElbow = bone(donor.root, 'R Forearm');
  sourceArm.rotateZ(0.65);
  sourceElbow.rotateX(-0.70);
  donor.root.position.add(new Vector3(3, 2, 1));
  const sourceDelta = world(sourceElbow).multiply(sourceRest.invert());
  const heading = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 1.2);
  const goal = heading.clone().multiply(sourceDelta).multiply(heading.clone().invert()).multiply(targetRest);
  binding.sample();
  expect(world(forearm).angleTo(goal)).toBeLessThan(2e-5);
  expect(world(bone(target.root, 'L Hand')).angleTo(leftRest)).toBeLessThan(2e-5);
  expect(forearm.position.length()).toBe(originalLength);
  expect(bone(target.root, 'Pelvis').position.toArray()).toEqual(originalHips.toArray());
  binding.sample();
  expect(world(forearm).angleTo(goal)).toBeLessThan(2e-5);
});

it('matches a donor bent-elbow pose and palm orientation on a straighter target with different arm lengths', () => {
  const donor = loadSkeleton(), target = loadSkeleton();
  const arm = (root, label) => root.getObjectByName('Bip001 R ' + label);
  const elbow = arm(donor.root, 'Forearm');
  const hand = arm(target.root, 'Hand');
  hand.position.multiplyScalar(0.8);
  const restHandOffset = hand.position.clone();
  const elbowBend = root => {
    const upper = arm(root, 'UpperArm').getWorldPosition(new Vector3());
    const forearm = arm(root, 'Forearm').getWorldPosition(new Vector3());
    const wrist = arm(root, 'Hand').getWorldPosition(new Vector3());
    return forearm.clone().sub(upper).angleTo(wrist.sub(forearm));
  };
  const palmNormal = root => {
    const wrist = arm(root, 'Hand').getWorldPosition(new Vector3());
    const index = arm(root, 'Finger1').getWorldPosition(new Vector3()).sub(wrist);
    const pinky = arm(root, 'Finger4').getWorldPosition(new Vector3()).sub(wrist);
    return index.cross(pinky).normalize();
  };
  elbow.rotateZ(1.1);
  arm(donor.root, 'Hand').rotateX(0.6);
  expect(Math.abs(elbowBend(donor.root) - elbowBend(target.root))).toBeGreaterThan(0.8);
  const binding = bindBodyRetarget(donor.root, target.root, target.joints);
  for (const furtherBend of [0, 0.2, 0.5]) {
    elbow.rotateZ(furtherBend);
    binding.sample();
    expect(elbowBend(target.root)).toBeCloseTo(elbowBend(donor.root), 5);
    expect(palmNormal(target.root).dot(palmNormal(donor.root))).toBeCloseTo(1, 5);
    expect(hand.position.toArray()).toEqual(restHandOffset.toArray());
  }
});
