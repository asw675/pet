const MAX_JSON_BYTES = 1024 * 1024;
const MAX_TEXTURE_PIXELS = 48 * 1024 * 1024;
const MAX_TEXTURE_COUNT = 24;
const dimensions: Readonly<Record<string, number>> = {
  SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16,
};
const components: Readonly<Record<number, number>> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const sparseIndexSizes: Readonly<Record<number, number>> = { 5121: 1, 5123: 2, 5125: 4 };
const textureTransform = 'KHR_texture_transform';

function requireFormat(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid embedded GLB');
}

function integer(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function object(value: unknown): Record<string, unknown> {
  requireFormat(typeof value === 'object' && value !== null && !Array.isArray(value));
  return value as Record<string, unknown>;
}

function items(value: unknown, minimum: number, maximum: number): unknown[] {
  requireFormat(Array.isArray(value) && value.length >= minimum && value.length <= maximum);
  return value;
}

function checkTextureTransform(value: unknown): void {
  const extensions = object(value);
  requireFormat(Object.keys(extensions).length === 1 && Object.hasOwn(extensions, textureTransform));
  const transform = object(extensions[textureTransform]);
  for (const [key, child] of Object.entries(transform)) {
    if (key === 'offset' || key === 'scale') {
      requireFormat(items(child, 2, 2).every(entry => typeof entry === 'number' && Number.isFinite(entry)));
    } else if (key === 'rotation') {
      requireFormat(typeof child === 'number' && Number.isFinite(child));
    } else {
      requireFormat(key === 'texCoord' && integer(child, 0, 3));
    }
  }
}

/** The renderer accepts core glTF 2 models with one embedded binary buffer and
 * embedded PNGs, including sparse morph accessors and built-in UV transforms. */
export function validateEmbeddedGlb(bytes: Uint8Array, bundledAnimations = false): void {
  const accessorLimit = bundledAnimations ? 8192 : 2048;
  requireFormat(bytes.byteLength >= 32);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  requireFormat(view.getUint32(0, true) === 0x46546c67 && view.getUint32(4, true) === 2
    && view.getUint32(8, true) === bytes.byteLength);
  const jsonSize = view.getUint32(12, true);
  const binaryHeader = 20 + jsonSize;
  requireFormat(integer(jsonSize, 4, bundledAnimations ? 2 * MAX_JSON_BYTES : MAX_JSON_BYTES) && jsonSize % 4 === 0
    && binaryHeader + 8 <= bytes.byteLength && view.getUint32(16, true) === 0x4e4f534a);
  const binStart = binaryHeader + 8;
  const binLength = view.getUint32(binaryHeader, true);
  requireFormat(binLength % 4 === 0 && binStart + binLength === bytes.byteLength
    && view.getUint32(binaryHeader + 4, true) === 0x004e4942);

  const root = object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(20, binaryHeader))));
  const pending: unknown[] = [root];
  while (pending.length) {
    const current = pending.pop();
    if (!current || typeof current !== 'object') continue;
    for (const [key, child] of Object.entries(current)) {
      requireFormat(!['__proto__', 'constructor', 'prototype', 'uri'].includes(key));
      if (key === 'extensions') checkTextureTransform(child);
      if (key === 'extensionsUsed' || key === 'extensionsRequired') {
        requireFormat(items(child, 0, 1).every(extension => extension === textureTransform));
      }
      if (child && typeof child === 'object') pending.push(child);
    }
  }
  requireFormat(object(root.asset).version === '2.0');
  const buffer = object(items(root.buffers, 1, 1)[0]);
  requireFormat(integer(buffer.byteLength, Math.max(1, binLength - 3), binLength));
  const bufferLength = buffer.byteLength;
  const views = items(root.bufferViews, 1, accessorLimit).map(entry => {
    const { buffer, byteOffset = 0, byteLength, byteStride } = object(entry);
    requireFormat(buffer === 0 && integer(byteOffset, 0, bufferLength)
      && integer(byteLength, 1, bufferLength - byteOffset)
      && (byteStride === undefined || integer(byteStride, 4, 252)));
    return { byteOffset, byteLength, byteStride: byteStride as number | undefined };
  });
  let scalarCount = 0;
  const accessors = items(root.accessors, 1, accessorLimit).map(object);
  for (const entry of accessors) {
    const { bufferView, byteOffset = 0, count, type, componentType, sparse } = object(entry);
    requireFormat(integer(count, 1, 1_000_000) && typeof type === 'string' && Object.hasOwn(dimensions, type)
      && typeof componentType === 'number' && Object.hasOwn(components, componentType));
    const componentBytes = components[componentType]!;
    const dimension = dimensions[type]!;
    const row = type === 'MAT2' ? 2 : type === 'MAT3' ? 3 : type === 'MAT4' ? 4 : undefined;
    const width = row === undefined ? dimension * componentBytes : Math.ceil(row * componentBytes / 4) * 4 * row;
    scalarCount += count * dimension;
    requireFormat(scalarCount <= 18_000_000);
    if (bufferView !== undefined) {
      requireFormat(integer(bufferView, 0, views.length - 1));
      const layout = views[bufferView]!;
      const stride = layout.byteStride ?? width;
      requireFormat(stride >= width && integer(byteOffset, 0, layout.byteLength)
        && byteOffset + (count - 1) * stride + width <= layout.byteLength
        && byteOffset % componentBytes === 0 && stride % componentBytes === 0);
    } else requireFormat(byteOffset === 0);

    if (sparse !== undefined) {
      const { count: sparseCount, indices: rawIndices, values: rawValues } = object(sparse);
      const indices = object(rawIndices), values = object(rawValues);
      const { componentType: indexType, byteOffset: indexOffset = 0 } = indices;
      const valueOffset = values.byteOffset ?? 0;
      requireFormat(integer(sparseCount, 1, count) && integer(indices.bufferView, 0, views.length - 1)
        && integer(values.bufferView, 0, views.length - 1) && typeof indexType === 'number'
        && Object.hasOwn(sparseIndexSizes, indexType));
      const indexLayout = views[indices.bufferView]!, valueLayout = views[values.bufferView]!;
      const indexSize = sparseIndexSizes[indexType]!;
      requireFormat(indexLayout.byteStride === undefined && valueLayout.byteStride === undefined
        && integer(indexOffset, 0, indexLayout.byteLength - sparseCount * indexSize)
        && integer(valueOffset, 0, valueLayout.byteLength - sparseCount * width)
        && indexOffset % indexSize === 0 && valueOffset % componentBytes === 0);
      let previous = -1;
      for (let entry = 0; entry < sparseCount; entry++) {
        const offset = binStart + indexLayout.byteOffset + indexOffset + entry * indexSize;
        const index = indexSize === 1 ? view.getUint8(offset) : indexSize === 2 ? view.getUint16(offset, true) : view.getUint32(offset, true);
        requireFormat(index > previous && index < count);
        previous = index;
      }
    }
  }

  let texturePixels = 0;
  const images = items(root.images ?? [], 0, MAX_TEXTURE_COUNT);
  for (const image of images) {
    const { bufferView, mimeType } = object(image);
    requireFormat(mimeType === 'image/png' && integer(bufferView, 0, views.length - 1));
    const { byteOffset, byteLength } = views[bufferView]!;
    const png = binStart + byteOffset;
    requireFormat(byteLength >= 45 && view.getUint32(png) === 0x89504e47 && view.getUint32(png + 4) === 0x0d0a1a0a
      && view.getUint32(png + 8) === 13 && view.getUint32(png + 12) === 0x49484452);
    const width = view.getUint32(png + 16);
    const height = view.getUint32(png + 20);
    requireFormat(integer(width, 1, 2048) && integer(height, 1, 2048));
    texturePixels += width * height;
    requireFormat(texturePixels <= MAX_TEXTURE_PIXELS);
  }
  for (const texture of items(root.textures ?? [], 0, MAX_TEXTURE_COUNT)) {
    requireFormat(integer(object(texture).source, 0, images.length - 1));
  }

  const nodes = items(root.nodes, 1, 1024).map(object);
  const children = nodes.map(node => items(node.children ?? [], 0, nodes.length).map(index => {
    requireFormat(integer(index, 0, nodes.length - 1));
    return index;
  }));
  const parents = new Set<number>();
  for (const branch of children) for (const child of branch) {
    requireFormat(!parents.has(child));
    parents.add(child);
  }
  const visiting = new Set<number>();
  const visited = new Set<number>();
  function visit(index: number, depth: number) {
    requireFormat(depth <= 128 && !visiting.has(index));
    if (visited.has(index)) return;
    visiting.add(index);
    for (const child of children[index]!) visit(child, depth + 1);
    visiting.delete(index);
    visited.add(index);
  }
  for (let index = 0; index < nodes.length; index++) visit(index, 0);
  for (const scene of items(root.scenes, 1, 16)) {
    for (const index of items(object(scene).nodes, 1, nodes.length)) requireFormat(integer(index, 0, nodes.length - 1) && !parents.has(index));
  }
  for (const mesh of items(root.meshes, 1, 128)) {
    for (const primitive of items(object(mesh).primitives, 1, 32)) {
      const { attributes, targets = [] } = object(primitive);
      requireFormat(Number.isInteger(object(attributes).POSITION));
      items(targets, 0, 64);
    }
  }
  items(root.skins ?? [], 0, 32);
  const animations = items(root.animations ?? [], 0, 64);
  if (bundledAnimations) {
    for (const animation of animations) {
      const { channels, name, samplers } = object(animation);
      requireFormat(typeof name === 'string' && name.length > 0 && name.length <= 256);
      const tracks = items(samplers, 1, 3072).map(object);
      const targets = new Set<string>();
      for (const channel of items(channels, 1, tracks.length).map(object)) {
        const { path, node } = object(channel.target);
        requireFormat(integer(node, 0, nodes.length - 1) && integer(channel.sampler, 0, tracks.length - 1)
          && (path === 'translation' || path === 'rotation' || path === 'scale') && !Object.hasOwn(nodes[node]!, 'matrix'));
        const id = node + '/' + path;
        requireFormat(!targets.has(id));
        targets.add(id);
        const { input, output, interpolation } = tracks[channel.sampler]!;
        requireFormat(integer(input, 0, accessors.length - 1) && integer(output, 0, accessors.length - 1)
          && (interpolation === 'LINEAR' || interpolation === undefined));
        const time = accessors[input]!, values = accessors[output]!;
        requireFormat(time.componentType === 5126 && values.componentType === 5126 && time.type === 'SCALAR'
          && values.type === (path === 'rotation' ? 'VEC4' : 'VEC3') && time.count === values.count);
      }
    }
  }
}
