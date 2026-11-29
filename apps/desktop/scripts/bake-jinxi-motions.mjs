import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { Bone, Group, Object3D, PropertyBinding } from 'three';
import { createServer } from 'vite';
import { bindBodyRetarget } from './retarget-body-motion.mjs';

const desktop = fileURLToPath(new URL('..', import.meta.url));
const packs = join(desktop, 'src/renderer/asset-packs');
const donors = JSON.parse(readFileSync(join(packs, 'jinxi-borrowed.json'), 'utf8'));
const controllers = JSON.parse(readFileSync(join(packs, 'model-motions/dorm-controllers.json'), 'utf8'));
const output = join(packs, 'borrowed-motions/jinxi.motion');
const args = process.argv.slice(2);
if (args.length > 1 || args.length && args[0] !== '--check') throw new Error('Usage: node bake-jinxi-motions.mjs [--check]');

// Read just the rest skeleton. Keep the original hierarchy for Unity path binding,
// and the same display names and node transforms as the desktop GLTFLoader.
function readSkeleton(characterId, outfitId, mapSourceJoints) {
  const bytes = readFileSync(join(desktop, 'model-library', characterId, outfitId, 'model.glb'));
  const gltf = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString('utf8'));
  const weighted = new Set(gltf.skins.flatMap(skin => skin.joints));
  const nodes = gltf.nodes.map((def, index) => {
    const object = weighted.has(index) ? new Bone() : new Object3D();
    object.name = PropertyBinding.sanitizeNodeName(def.name ?? '');
    if (def.matrix) {
      object.matrix.fromArray(def.matrix).decompose(object.position, object.quaternion, object.scale);
    } else {
      if (def.translation) object.position.fromArray(def.translation);
      if (def.rotation) object.quaternion.fromArray(def.rotation);
      if (def.scale) object.scale.fromArray(def.scale);
    }
    return object;
  });
  for (const [index, def] of gltf.nodes.entries()) {
    for (const child of def.children ?? []) nodes[index].add(nodes[child]);
  }
  const root = new Group();
  for (const index of gltf.scenes[gltf.scene ?? 0].nodes) root.add(nodes[index]);
  root.updateMatrixWorld(true);
  return { root, joints: mapSourceJoints(gltf.nodes, new Map(nodes.entries())) };
}

// Sample the same authored rotations and phase boundaries used on the donor.
// Encode just the target's body joints, in the desktop player's existing track format.
function bakePart(part, donor, binding, SourceMotionPlayer) {
  const player = new SourceMotionPlayer({ selected: [part] }, donor.joints, false);
  assert.ok(player.motions.has('source.selected'), 'Donor body motion did not bind');
  const frames = part.frames;
  const samples = Buffer.alloc(binding.tracks.length * frames * 8);
  for (let frame = 0; frame < frames; frame++) {
    player.restore();
    player.pose('source.selected', part.duration * frame / Math.max(1, frames - 1), 1);
    binding.sample();
    for (const [i, track] of binding.tracks.entries()) {
      const q = track.joint.quaternion;
      assert.ok(Math.abs(q.lengthSq() - 1) < 1e-4, 'Invalid rotation for ' + track.label);
      const offset = (i * frames + frame) * 8;
      for (const [axis, value] of q.toArray().entries()) samples.writeInt16LE(Math.round(value * 32767), offset + axis * 2);
    }
  }
  player.restore();
  return { duration: part.duration, frames, paths: binding.tracks.map(track => track.path),
    samples: samples.toString('base64'), clips: part.clips };
}

// Use Vite's module runner to share the application's original typed curve decoder.
const vite = await createServer({ root: desktop, configFile: false, envDir: false,
  server: { middlewareMode: true, watch: null, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true } });
try {
  const { SourceMotionPlayer, mapSourceJoints } = await vite.ssrLoadModule('/src/renderer/rendering/source-motions.ts');
  const alternate = readSkeleton('jinxi', 'wuwa-20011', mapSourceJoints);
  const result = {};
  for (const donorInfo of donors) {
    const { characterId, outfitId } = donorInfo;
    const family = controllers[characterId + '/' + outfitId];
    const source = JSON.parse(gunzipSync(readFileSync(join(packs, 'model-motions', family + '.motion'))));
    const donor = readSkeleton(characterId, outfitId, mapSourceJoints);
    const target = readSkeleton('jinxi', 'wuwa-10011', mapSourceJoints);
    const binding = bindBodyRetarget(donor.root, target.root, target.joints);
    for (const { joint, path } of binding.tracks) {
      const other = alternate.joints.get(path);
      assert.ok(other && other.name === joint.name && other.quaternion.angleTo(joint.quaternion) < 0.001
        && other.position.distanceTo(joint.position) < 0.00001, 'Outfits disagree on joint ' + joint.name);
    }
    for (const { id, clip } of donorInfo.motions) {
      assert.ok(source[clip]?.length, 'Missing donor motion ' + family + '/' + clip);
      result[characterId + '.' + id] = source[clip].map(part => bakePart(part, donor, binding, SourceMotionPlayer));
    }
  }
  const json = Buffer.from(JSON.stringify(result));
  if (args[0] === '--check') assert.ok(gunzipSync(readFileSync(output)).equals(json), 'Rebaked curves differ');
  else {
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, gzipSync(json, { level: 9 }));
  }
  console.log(Object.keys(result).length + ' retargeted motions verified for both Jinxi outfits.');
} finally {
  await vite.close();
}
