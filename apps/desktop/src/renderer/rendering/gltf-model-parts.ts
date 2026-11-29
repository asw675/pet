import { Mesh, type Object3D } from 'three';

export interface ModelPart {
  readonly id: string;
  readonly label: string;
}

interface PartMeshes extends ModelPart {
  readonly meshes: Mesh[];
}

export function collectModelParts(root: Object3D, materialIndex: (mesh: Mesh) => number | undefined) {
  const parts = new Map<string, PartMeshes>();
  let unnamed = 0;
  root.traverse(object => {
    if (!(object instanceof Mesh) || !object.visible) return;
    const material = Array.isArray(object.material) ? undefined : object.material;
    const index = materialIndex(object);
    const id = index === undefined ? 'mesh-' + ++unnamed : 'material-' + index;
    const raw = (material?.name || object.name).trim();
    const label = raw && !/^mesh[\d_ .-]*$/iu.test(raw) ? raw.slice(0, 80) : '部件 ' + (parts.size + 1);
    const entry = parts.get(id);
    if (entry) entry.meshes.push(object);
    else parts.set(id, { id, label, meshes: [object] });
  });
  // A one-piece GLB has no independently hideable components.
  const options = parts.size > 1 ? [...parts.values()].map(({ id, label }) => ({ id, label })) : [];
  return {
    options,
    applyHidden(ids: readonly string[]): string[] {
      const requested = new Set(ids);
      const known = options.filter(part => requested.has(part.id)).map(part => part.id);
      if (known.length && known.length === options.length) known.pop();
      const hidden = new Set(known);
      for (const part of parts.values()) {
        for (const mesh of part.meshes) mesh.visible = !hidden.has(part.id);
      }
      return known;
    },
  };
}
