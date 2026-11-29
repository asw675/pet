import { Bone, Mesh, Quaternion, Vector3, type Object3D } from 'three';
import type { ResolvedPack } from '../../shared/resolve-character-pack';

interface MotionPart {
  readonly duration: number;
  readonly frames: number;
  readonly paths: readonly number[];
  readonly samples: string;
  readonly clips: readonly string[];
  readonly translations?: { readonly paths: readonly number[]; readonly samples: string };
  readonly face?: {
    readonly targets: readonly number[]; readonly samples: string; readonly duration: number; readonly frames: number;
    readonly min?: number; readonly max?: number;
  };
}
export type SourceMotionData = Record<string, readonly MotionPart[]>;
const files = import.meta.glob<string>('../asset-packs/model-motions/*.motion', {
  query: '?url&inline', import: 'default',
});
const modelFamilies = new WeakMap<ResolvedPack, string>();

export function associateSourceMotions(pack: ResolvedPack, family: string): ResolvedPack {
  modelFamilies.set(pack, family);
  return pack;
}

function decodeBase64(data: string): Uint8Array<ArrayBuffer> {
  const decoded = atob(data);
  const bytes = new Uint8Array(decoded.length);
  for (let i = 0; i < decoded.length; i++) bytes[i] = decoded.charCodeAt(i);
  return bytes;
}

export async function readMotionData(read: () => Promise<string>): Promise<SourceMotionData> {
  const url = await read();
  const bytes = decodeBase64(url.slice(url.indexOf(',') + 1));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return await new Response(stream).json() as SourceMotionData;
}

/** Outfits sharing a controller can reuse its immutable samples. Bone and face
 * bindings stay with each model's SourceMotionPlayer. */
export function createSourceMotionLoader(assets: typeof files) {
  let last: { family: string; data: Promise<SourceMotionData> } | undefined;
  return async (pack: ResolvedPack) => {
    const family = modelFamilies.get(pack);
    if (!family) return undefined;
    const read = assets['../asset-packs/model-motions/' + family + '.motion'];
    if (!read) return undefined;
    if (last?.family !== family) last = { family, data: readMotionData(read) };
    const entry = last;
    try {
      return { data: await entry.data, preferBunny: family.endsWith('-bunny') };
    } catch (error) {
      if (last === entry) last = undefined;
      throw error;
    }
  };
}

export const loadSourceMotions = createSourceMotionLoader(files);

const pathEncoder = new TextEncoder();
function crc32(path: string): number {
  let hash = 0xffffffff;
  for (const byte of pathEncoder.encode(path)) {
    hash ^= byte;
    for (let bit = 0; bit < 8; bit++) hash = (hash >>> 1) ^ ((hash & 1) ? 0xedb88320 : 0);
  }
  return (hash ^ 0xffffffff) >>> 0;
}

/** Unity bindings hash original hierarchy names; Three sanitizes those names on load. */
export function mapSourceJoints(
  nodes: readonly { name?: string; children?: readonly number[] }[],
  instances: ReadonlyMap<number, Object3D>,
): ReadonlyMap<number, Object3D> {
  const parents = new Map<number, number>();
  nodes.forEach((node, index) => node.children?.forEach(child => parents.set(child, index)));
  // glTF marks only joints present in a skin's joint array as Bones. Unweighted
  // arm, pelvis and other parent transforms still move their skinned descendants.
  const hierarchy = new Set<number>();
  for (const [index, instance] of instances) {
    if (!(instance instanceof Bone)) continue;
    let ancestor: number | undefined = index;
    while (ancestor !== undefined && !hierarchy.has(ancestor)) {
      hierarchy.add(ancestor);
      ancestor = parents.get(ancestor);
    }
  }
  const matches = new Map<number, Object3D | null>();
  for (const [index, instance] of instances) {
    if (!hierarchy.has(index) || instance instanceof Mesh) continue;
    let parent: number | undefined = index;
    let path = '';
    while (parent !== undefined) {
      const name = nodes[parent]?.name;
      if (!name) break;
      path = path ? name + '/' + path : name;
      const hash = crc32(path);
      if (!matches.has(hash)) matches.set(hash, instance);
      else if (matches.get(hash) !== instance) matches.set(hash, null);
      parent = parents.get(parent);
    }
  }
  return new Map([...matches].filter((pair): pair is [number, Object3D] => pair[0] !== 0 && pair[1] !== null));
}

interface Track { readonly joint: Object3D; readonly offset: number }
interface PositionTrack extends Track {
  readonly samples: DataView;
  readonly origin: Vector3;
}
interface FaceTarget { readonly weights: number[]; readonly index: number; readonly rest: number }

/** Original dorm expressions target the 'all/face' renderer. The GLB export
 * detaches 'face' from that parent and can split its primitives into meshes. */
export function mapSourceFace(model: Object3D): ReadonlyMap<number, readonly FaceTarget[]> {
  const result = new Map<number, FaceTarget[]>();
  model.getObjectByName('face')?.traverse(mesh => {
    if (!(mesh instanceof Mesh) || !mesh.morphTargetInfluences || !mesh.morphTargetDictionary) return;
    const weights = mesh.morphTargetInfluences;
    for (const [name, index] of Object.entries(mesh.morphTargetDictionary)) {
      const hash = crc32(name);
      const targets = result.get(hash) ?? [];
      targets.push({ weights, index, rest: weights[index] ?? 0 });
      result.set(hash, targets);
    }
  });
  return result;
}

interface BoundFace {
  readonly tracks: readonly { target: FaceTarget; offset: number }[];
  readonly samples: Uint8Array;
  readonly duration: number;
  readonly frames: number;
  readonly min: number;
  readonly range: number;
}

function bindFace(face: MotionPart['face'], targets?: ReadonlyMap<number, readonly FaceTarget[]>): BoundFace | undefined {
  if (!face || !targets?.size) return undefined;
  const tracks = face.targets.flatMap((hash, i) => (targets.get(hash) ?? []).map(target => ({ target, offset: i * face.frames })));
  const min = face.min ?? 0;
  return tracks.length ? { tracks, samples: decodeBase64(face.samples), frames: face.frames,
    duration: face.duration, min, range: (face.max ?? 1) - min } : undefined;
}

interface BoundPart extends MotionPart {
  readonly tracks: readonly Track[];
  readonly positions: readonly PositionTrack[];
  readonly expression: BoundFace | undefined;
  decoded?: DataView;
}
interface BoundMotion {
  readonly name: string;
  readonly parts: readonly BoundPart[];
  readonly duration: number;
  readonly faceOnly: boolean;
}

const semanticPatterns: Readonly<Record<string, RegExp>> = {
  // Named defaults from the racing, Anchorage and Noshiro Base Layer controllers.
  // Other similarly named states (for example carwash or conversation) are separate motions.
  idle: /^(?:(?:ggx|xc|ab|nd_zhan)_idle_01|(?:bunny_|0[123]_01_)?idle(?:_?0?[12])?(?:\.\d+)?)$/u,
  walk: /(?:^|_)walk_?0?[12](?:\.\d+)?$/u,
  happy: /(?:^|_)happy_?0[12]$/u,
  celebrate: /(?:^|_)(?:clap_?0[12]|happy_?02)$/u,
  talk: /(?:^|_)(?:talk|shuohua_idle)_?0?[12]$/u,
  'tap.head': /(?:^|_)(?:hi|happy|hello)_?0[12]$/u,
  'tap.body': /(?:^|_)(?:curious|amazed?|doubt)_?0[12]$/u,
};

function readPosition(samples: DataView, offset: number, result: Vector3): Vector3 {
  return result.set(samples.getFloat32(offset, true), samples.getFloat32(offset + 4, true), samples.getFloat32(offset + 8, true));
}

function bindPositions(part: MotionPart, joints: ReadonlyMap<number, Object3D>, origins: Map<number, Vector3>): PositionTrack[] {
  if (!part.translations) return [];
  const samples = new DataView(decodeBase64(part.translations.samples).buffer);
  return part.translations.paths.flatMap((path, index) => {
    const joint = joints.get(path);
    if (!joint) return [];
    const offset = index * part.frames * 12;
    let origin = origins.get(path);
    if (!origin) {
      // Keep one origin for the complete performance, including start/loop/end.
      origin = readPosition(samples, offset, new Vector3());
      origins.set(path, origin);
    }
    return [{ joint, offset, samples, origin }];
  });
}

/** Apply local skeletal movement over the desktop pose. Root displacement
 * is anchored to the clip's first sample within the transparent window. */
export class SourceMotionPlayer {
  readonly motions = new Map<string, BoundMotion>();
  private readonly selected = new Map<string, string>();
  private readonly previous = new Map<Object3D, Quaternion>();
  private readonly sample = new Quaternion();
  private readonly next = new Quaternion();
  private readonly restorePool = new Map<Object3D, Quaternion>();
  private readonly previousPositions = new Map<Object3D, Vector3>();
  private readonly positionPool = new Map<Object3D, Vector3>();
  private readonly position = new Vector3();
  private readonly nextPosition = new Vector3();
  private readonly previousFace = new Map<FaceTarget, number>();

  constructor(data: SourceMotionData, joints: ReadonlyMap<number, Object3D>, preferBunny: boolean,
    faceTargets?: ReadonlyMap<number, readonly FaceTarget[]>) {
    const npc = new Map<string, { key: string; score: number }>();
    for (const [name, motion] of Object.entries(data)) {
      const origins = new Map<number, Vector3>();
      const parts = motion.map(part => ({
        ...part, tracks: part.paths.flatMap((path, index) => {
          const joint = joints.get(path);
          return joint ? [{ joint, offset: index * part.frames * 8 }] : [];
        }),
        positions: bindPositions(part, joints, origins),
        expression: bindFace(part.face, faceTargets),
      }));
      const faceOnly = parts.length > 0 && parts.every(part => !part.paths.length && part.expression);
      if (!parts.length || (!faceOnly && parts.some(part => part.tracks.length < 4))) continue;
      const key = 'source.' + name;
      const variant = /^(03_01_\w+)\.\d+$/u.exec(name);
      if (variant) {
        const previous = npc.get(variant[1]!);
        const score = parts.reduce((sum, part) => sum + part.tracks.length, 0);
        if (previous && previous.score >= score) continue;
        if (previous) this.motions.delete(previous.key);
        npc.set(variant[1]!, { key, score });
      }
      this.motions.set(key, { name, parts, faceOnly, duration: parts.reduce((sum, part) => sum + part.duration, 0) });
    }
    const names = [...this.motions.keys()].filter(key => !this.motions.get(key)!.faceOnly).sort((a, b) => {
      if (!preferBunny) return a.localeCompare(b);
      return Number(b.startsWith('source.bunny_')) - Number(a.startsWith('source.bunny_')) || a.localeCompare(b);
    });
    for (const [semantic, pattern] of Object.entries(semanticPatterns)) {
      const key = names.find(name => pattern.test(this.motions.get(name)!.name));
      if (key) this.selected.set(semantic, key);
    }
  }

  motionFor(semantic: string): string | undefined {
    return this.motions.has(semantic) ? semantic : this.selected.get(semantic);
  }

  restore(): void {
    for (const [joint, rotation] of this.previous) joint.quaternion.copy(rotation);
    this.previous.clear();
    for (const [joint, position] of this.previousPositions) joint.position.copy(position);
    this.previousPositions.clear();
    for (const [target, value] of this.previousFace) target.weights[target.index] = value;
    this.previousFace.clear();
  }

  pose(key: string, elapsed: number, weight: number): void {
    const motion = this.motions.get(key);
    if (!motion || weight <= 0) return;
    elapsed = Math.min(motion.duration, Math.max(0, elapsed));
    let part: BoundPart | undefined;
    for (part of motion.parts) {
      if (elapsed <= part.duration) break;
      elapsed -= part.duration;
    }
    if (!part) return;
    const bytes = part.decoded ??= new DataView(decodeBase64(part.samples).buffer);
    const coordinate = Math.min(part.frames - 1, Math.max(0, elapsed / part.duration * (part.frames - 1)));
    const frame = Math.floor(coordinate);
    const nextFrame = Math.min(frame + 1, part.frames - 1);
    for (const { joint, offset } of part.tracks) {
      let previous = this.restorePool.get(joint);
      if (!previous) { previous = new Quaternion(); this.restorePool.set(joint, previous); }
      this.previous.set(joint, previous.copy(joint.quaternion));
      this.readQuaternion(bytes, offset + frame * 8, this.sample);
      this.readQuaternion(bytes, offset + nextFrame * 8, this.next);
      joint.quaternion.slerp(this.sample.slerp(this.next, coordinate - frame), weight);
    }
    for (const { joint, offset, samples, origin } of part.positions) {
      let previous = this.positionPool.get(joint);
      if (!previous) { previous = new Vector3(); this.positionPool.set(joint, previous); }
      this.previousPositions.set(joint, previous.copy(joint.position));
      readPosition(samples, offset + frame * 12, this.position);
      readPosition(samples, offset + nextFrame * 12, this.nextPosition);
      this.position.lerp(this.nextPosition, coordinate - frame).sub(origin);
      joint.position.addScaledVector(this.position, weight);
    }
    const expression = part.expression;
    if (expression) {
      const at = Math.min(1, elapsed / expression.duration) * (expression.frames - 1);
      const left = Math.floor(at), right = Math.min(left + 1, expression.frames - 1);
      for (const { target, offset } of expression.tracks) {
        const a = expression.samples[offset + left]!, b = expression.samples[offset + right]!;
        const authored = expression.min + (a + (b - a) * (at - left)) / 255 * expression.range;
        const current = target.weights[target.index] ?? 0;
        if (!this.previousFace.has(target)) this.previousFace.set(target, current);
        // Preserve a live blink, look or speech contribution above the neutral weight.
        const overlaid = authored + Math.max(0, current - target.rest) * Math.max(0, 1 - authored);
        target.weights[target.index] = current + (overlaid - current) * weight;
      }
    }
  }

  private readQuaternion(view: DataView, position: number, target: Quaternion): void {
    target.set(view.getInt16(position, true) / 32767, view.getInt16(position + 2, true) / 32767,
      view.getInt16(position + 4, true) / 32767, view.getInt16(position + 6, true) / 32767).normalize();
  }
}
