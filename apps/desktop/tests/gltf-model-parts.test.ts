import { Group, Mesh, MeshBasicMaterial } from 'three';
import { expect, it } from 'vitest';
import { collectModelParts } from '../src/renderer/rendering/gltf-model-parts';

it('keeps split primitives with one source material together and restores the outfit defaults', () => {
  const root = new Group();
  const hair = new Mesh(undefined, new MeshBasicMaterial({ name: '头发' }));
  const second = hair.clone();
  const body = new Mesh(undefined, new MeshBasicMaterial({ name: '身体' }));
  root.add(hair, second, body);
  const parts = collectModelParts(root, mesh => mesh === body ? 1 : 0);
  expect(parts.options).toEqual([{ id: 'material-0', label: '头发' }, { id: 'material-1', label: '身体' }]);
  expect(parts.applyHidden(['unknown', 'material-0'])).toEqual(['material-0']);
  expect([hair.visible, second.visible, body.visible]).toEqual([false, false, true]);
  expect(parts.applyHidden(['material-0', 'material-1'])).toEqual(['material-0']);
  expect(parts.applyHidden([])).toEqual([]);
  expect([hair.visible, second.visible, body.visible]).toEqual([true, true, true]);
});
