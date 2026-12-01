import {
  ClampToEdgeWrapping, LinearFilter, LinearMipmapLinearFilter, LinearMipmapNearestFilter,
  LoadingManager, Mesh, MeshBasicMaterial, MeshStandardMaterial, MirroredRepeatWrapping, NearestFilter, NearestMipmapLinearFilter,
  NearestMipmapNearestFilter, RepeatWrapping, SkinnedMesh, Texture,
  Object3D, type AnimationClip, type BufferGeometry, type Group, type Material, type Skeleton,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mapSourceJoints } from './source-motions';
import { collectModelParts } from './gltf-model-parts';

interface TextureDef { source?: number; sampler?: number }
interface ImageDef { bufferView?: number; mimeType?: string; uri?: string }
interface SamplerDef { magFilter?: number; minFilter?: number; wrapS?: number; wrapT?: number }

const magFilter = { 9728: NearestFilter, 9729: LinearFilter } as const;
const minFilter = { ...magFilter, 9984: NearestMipmapNearestFilter, 9985: LinearMipmapNearestFilter,
  9986: NearestMipmapLinearFilter, 9987: LinearMipmapLinearFilter } as const;
const wrapping = { 33071: ClampToEdgeWrapping, 33648: MirroredRepeatWrapping, 10497: RepeatWrapping } as const;

function choice<T extends number>(choices: Readonly<Record<number, T>>, key: number | undefined, fallback: T): T {
  return key === undefined ? fallback : choices[key] ?? fallback;
}

async function decodeTexture(buffer: ArrayBuffer): Promise<ImageBitmap> {
  const header = new DataView(buffer);
  if (buffer.byteLength < 33 || header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a
    || header.getUint32(12) !== 0x49484452) throw new Error('GLB image is not a PNG');
  const width = header.getUint32(16), height = header.getUint32(20);
  if (width < 1 || height < 1 || width > 2048 || height > 2048) throw new RangeError('GLB PNG dimensions exceed limits');
  // The pet runs in a small viewport. Cap the uploaded texture while retaining the original GLB.
  const scale = Math.min(1, 1024 / Math.max(width, height));
  return createImageBitmap(new Blob([buffer], { type: 'image/png' }), {
    imageOrientation: 'none', premultiplyAlpha: 'none', colorSpaceConversion: 'none',
    ...(scale < 1 ? {
      resizeWidth: Math.max(1, Math.round(width * scale)), resizeHeight: Math.max(1, Math.round(height * scale)),
      resizeQuality: 'high' as const,
    } : {}),
  });
}

function disposeModel(model: Group): void {
  const geometries = new Set<BufferGeometry>();
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  const skeletons = new Set<Skeleton>();
  model.traverse(object => {
    if (!(object instanceof Mesh)) return;
    geometries.add(object.geometry);
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (materials.has(material)) continue;
      materials.add(material);
      for (const value of Object.values(material)) if (value instanceof Texture) textures.add(value);
    }
    if (object instanceof SkinnedMesh) skeletons.add(object.skeleton);
  });
  for (const value of textures) value.dispose();
  for (const value of materials) value.dispose();
  for (const value of geometries) value.dispose();
  for (const value of skeletons) value.dispose();
}

export interface GltfAsset {
  readonly model: Group;
  readonly animations: readonly AnimationClip[];
  readonly sourceJoints: ReturnType<typeof mapSourceJoints>;
  readonly parts: ReturnType<typeof collectModelParts>;
  dispose(): void;
}

const gf2Iris = /(?:^|_)eyenew$/iu;
const gf2EyePass = /(?:^|_)eyenew(?:add|mul)(?:_|$)/iu;

/** Use painted colours and omit unsupported shader passes when the original iris is present. */
export function usePaintedFace(model: Group, girlsFrontline2 = false): void {
  const replacements = new Map<MeshStandardMaterial, MeshBasicMaterial>();
  let hasIris = false;
  if (girlsFrontline2) model.traverse(object => {
    if (object instanceof Mesh && object.material instanceof MeshStandardMaterial
      && object.material.map && gf2Iris.test(object.material.name)) hasIris = true;
  });
  model.traverse(object => {
    if (!(object instanceof Mesh) || !(object.material instanceof MeshStandardMaterial)) return;
    const source = object.material;
    if (hasIris && gf2EyePass.test(source.name)) {
      object.visible = false;
      return;
    }
    if (girlsFrontline2 && /(?:^|_)glass_ubertrans$/iu.test(source.name)) {
      source.transparent = true;
      source.depthWrite = false;
      source.opacity = Math.min(source.opacity, 0.35);
    }
    const iris = girlsFrontline2 && gf2Iris.test(source.name);
    const painted = iris || (girlsFrontline2 && /(?:^|_)(?:face|eyelash)uber$/iu.test(source.name));
    if ((!painted && source.userData.mmdFace !== true) || !source.map) return;
    let material = replacements.get(source);
    if (!material) {
      material = new MeshBasicMaterial({ name: source.name, map: source.map, color: source.color,
        opacity: source.opacity, transparent: source.transparent, alphaTest: source.alphaTest,
        alphaMap: source.alphaMap, side: source.side, depthTest: source.depthTest, depthWrite: source.depthWrite,
        vertexColors: source.vertexColors, toneMapped: false, polygonOffset: iris || source.polygonOffset,
        polygonOffsetFactor: iris ? -1 : source.polygonOffsetFactor, polygonOffsetUnits: iris ? -2 : source.polygonOffsetUnits });
      material.userData = source.userData;
      replacements.set(source, material);
    }
    object.material = material;
  });
  for (const material of replacements.keys()) material.dispose();
}

/** Decode verified, self-contained GLB data in the renderer without loading any URL. */
export async function loadGltfAsset(buffer: ArrayBuffer, signal: AbortSignal, girlsFrontline2 = false): Promise<GltfAsset> {
  signal.throwIfAborted();
  const manager = new LoadingManager();
  manager.setURLModifier(() => { throw new Error('GLB external resources are disabled'); });
  const loader = new GLTFLoader(manager);
  const images = new Map<number, Promise<ImageBitmap>>();
  const bitmaps = new Set<ImageBitmap>();
  const textures = new Set<Texture>();
  let model: Group | undefined;
  let disposed = false;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (model) disposeModel(model);
    else for (const texture of textures) texture.dispose();
    for (const bitmap of bitmaps) bitmap.close();
    images.clear();
    bitmaps.clear();
    textures.clear();
  };
  loader.register(parser => ({
    name: 'pet-desktop-embedded-png',
    async loadTexture(index: number): Promise<Texture> {
      signal.throwIfAborted();
      const json = parser.json as { textures?: TextureDef[]; images?: ImageDef[]; samplers?: SamplerDef[] };
      const settings = json.textures?.[index];
      const imageIndex = settings?.source;
      const image = imageIndex === undefined ? undefined : json.images?.[imageIndex];
      if (imageIndex === undefined || image?.bufferView === undefined || image.uri !== undefined || image.mimeType !== 'image/png') {
        throw new Error('GLB requires an embedded PNG');
      }
      let cached = images.get(imageIndex);
      if (!cached) {
        cached = (parser.getDependency('bufferView', image.bufferView) as Promise<ArrayBuffer>)
          .then(async bytes => {
            signal.throwIfAborted();
            const bitmap = await decodeTexture(bytes);
            if (signal.aborted || disposed) {
              bitmap.close();
              throw new Error('GLB texture decode was aborted');
            }
            bitmaps.add(bitmap);
            return bitmap;
          });
        images.set(imageIndex, cached);
      }
      const bitmap = await cached;
      signal.throwIfAborted();
      if (disposed) throw new Error('GLB textures were disposed');
      const texture = new Texture(bitmap);
      textures.add(texture);
      const sampler = settings?.sampler === undefined ? undefined : json.samplers?.[settings.sampler];
      texture.flipY = false;
      texture.magFilter = choice(magFilter, sampler?.magFilter, LinearFilter);
      texture.minFilter = choice(minFilter, sampler?.minFilter, LinearMipmapLinearFilter);
      texture.wrapS = choice(wrapping, sampler?.wrapS, RepeatWrapping);
      texture.wrapT = choice(wrapping, sampler?.wrapT, RepeatWrapping);
      texture.generateMipmaps = texture.minFilter !== LinearFilter && texture.minFilter !== NearestFilter;
      texture.needsUpdate = true;
      parser.associations.set(texture, { textures: index });
      return texture;
    },
  }));
  let cancel: (() => void) | undefined;
  try {
    const parsing = loader.parseAsync(buffer, '').then(gltf => {
      if (disposed) {
        disposeModel(gltf.scene);
        throw new Error('GLB loading was aborted');
      }
      model = gltf.scene;
      usePaintedFace(model, girlsFrontline2);
      const parts = collectModelParts(model, mesh => {
        const association = gltf.parser.associations.get(mesh);
        return gltf.parser.json.meshes?.[association?.meshes ?? -1]?.primitives?.[association?.primitives ?? -1]?.material;
      });
      const instances = new Map<number, Object3D>();
      for (const [instance, association] of gltf.parser.associations) {
        const index = (association as { nodes?: number }).nodes;
        if (instance instanceof Object3D && index !== undefined) instances.set(index, instance);
      }
      const sourceJoints = mapSourceJoints(gltf.parser.json.nodes ?? [], instances);
      return { model, animations: gltf.animations, sourceJoints, parts, dispose };
    });
    const aborted = new Promise<never>((_resolve, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
    });
    const asset = await Promise.race([parsing, aborted]);
    signal.throwIfAborted();
    return asset;
  } catch (error) {
    dispose();
    throw error;
  } finally {
    if (cancel) signal.removeEventListener('abort', cancel);
  }
}
