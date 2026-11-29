import { AnimationClip, Group, Object3D, VectorKeyframeTrack } from 'three';
import { expect, test } from 'vitest';
import { createGltfActions } from '../src/renderer/rendering/gltf-actions';
import { EmbeddedMotions } from '../src/renderer/rendering/gltf-embedded-motions';

test('exposes and plays the selected original clip and restores the current desktop pose', async () => {
  const model = new Group();
  const bone = new Object3D();
  bone.name = 'hand';
  model.add(bone);
  const idle = new AnimationClip('c_Test_slg_Idle', 1, [
    new VectorKeyframeTrack('hand.position', [0, 1], [0, 0, 0, 0, 2, 0]),
  ]);
  const salute = new AnimationClip('c_Test_slg_Salute', 1, [
    new VectorKeyframeTrack('hand.position', [0, 1], [0, 0, 0, 0, 4, 0]),
  ]);
  const bedroom = new AnimationClip('c_TestDorm_Bedroom_01_Idle', 1, idle.tracks);
  const embedded = new EmbeddedMotions(model, [bedroom, idle, salute]);
  const { actions, menuMotions } = createGltfActions({}, 'model', undefined, undefined, undefined, embedded);
  expect(menuMotions.map(option => option.id)).toEqual(['gltf.0', 'gltf.1', 'gltf.2']);
  expect(embedded.idle).toBe('gltf.1');
  const finished = actions.play({ requestId: 'salute', semanticId: 'gltf.2', priority: 1, loop: false, blendMs: 0 });
  bone.position.y = 7;
  actions.tick(0.5);
  embedded.pose(actions.current!.clipId, actions.current!.elapsedInFrameMs / 1000);
  expect(bone.position.y).toBeCloseTo(2);
  embedded.restore();
  expect(bone.position.y).toBe(7);
  actions.tick(0.5);
  await expect(finished).resolves.toMatchObject({ status: 'completed' });
  embedded.dispose();
  actions.destroy();
});
