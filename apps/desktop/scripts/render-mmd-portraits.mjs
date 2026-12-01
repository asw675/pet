import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync, inflateSync } from 'node:zlib';
import { Box3, Matrix3, Vector3 } from 'three';
import { createServer } from 'vite';

const desktop = fileURLToPath(new URL('..', import.meta.url));
const girlsFrontline2 = process.argv.includes('--girls-frontline-2');
const identityFile = girlsFrontline2 ? 'girls-frontline-2-identities.json' : 'mmd-library-identities.json';
const config = JSON.parse(readFileSync(join(desktop, 'scripts', identityFile), 'utf8'));
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const width = 224;
const height = 328;
const refresh = process.argv.includes('--refresh');
const validateOnly = process.argv.includes('--validate-only');

function paeth(a, b, c) {
  const p = a + b - c;
  const distances = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
  return distances[0] <= distances[1] && distances[0] <= distances[2] ? a
    : distances[1] <= distances[2] ? b : c;
}

// The converter emits non-interlaced RGB/RGBA PNGs. The Node renderer uploads
// nothing to a GPU, so expose their pixels to the portrait rasterizer.
globalThis.createImageBitmap = async (blob) => {
  const bytes = Buffer.from(await blob.arrayBuffer());
  assert.ok(bytes.subarray(0, 8).equals(signature));
  const w = bytes.readUInt32BE(16);
  const h = bytes.readUInt32BE(20);
  const channels = bytes[25] === 6 ? 4 : 3;
  assert.ok(bytes[24] === 8 && [2, 6].includes(bytes[25]) && bytes[28] === 0);
  const chunks = [];
  for (let at = 8; at < bytes.length;) {
    const length = bytes.readUInt32BE(at);
    if (bytes.toString('ascii', at + 4, at + 8) === 'IDAT') chunks.push(bytes.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  const raw = inflateSync(Buffer.concat(chunks));
  const stride = w * channels;
  const pixels = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const dest = y * stride + x;
      const left = x >= channels ? pixels[dest - channels] : 0;
      const up = y ? pixels[dest - stride] : 0;
      const diagonal = y && x >= channels ? pixels[dest - stride - channels] : 0;
      const predictor = filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1
        : filter === 4 ? paeth(left, up, diagonal) : 0;
      pixels[dest] = raw[y * (stride + 1) + 1 + x] + predictor;
    }
  }
  return { width: w, height: h, channels, pixels, close() {} };
};
globalThis.self = globalThis;

function pngChunk(name, bytes) {
  const type = Buffer.from(name);
  const result = Buffer.alloc(bytes.length + 12);
  result.writeUInt32BE(bytes.length);
  type.copy(result, 4);
  bytes.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, result.length - 4)), result.length - 4);
  return result;
}

function encodePng(pixels) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) pixels.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  return Buffer.concat([signature, pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(rows)), pngChunk('IEND', Buffer.alloc(0))]);
}

function drawAvatar(avatar) {
  avatar.updateMatrixWorld(true);
  const bounds = new Box3().setFromObject(avatar, true);
  const size = bounds.getSize(new Vector3());
  const center = bounds.getCenter(new Vector3());
  const scale = Math.min((width - 12) / size.x, (height - 12) / size.y);
  const output = Buffer.alloc(width * height * 4);
  const depth = new Float32Array(width * height).fill(-Infinity);
  const point = new Vector3();
  avatar.traverse(mesh => {
    if (!mesh.isMesh || !mesh.visible || !mesh.geometry.index) return;
    const { attributes, index } = mesh.geometry;
    const { material } = mesh;
    const texture = material.map?.image;
    const { position, normal, uv } = attributes;
    const positions = new Float32Array(position.count * 4);
    const normalMatrix = new Matrix3().getNormalMatrix(mesh.matrixWorld);
    for (let i = 0; i < position.count; i++) {
      mesh.getVertexPosition(i, point).applyMatrix4(mesh.matrixWorld);
      positions[4 * i] = (point.x - center.x) * scale + width / 2;
      positions[4 * i + 1] = (center.y - point.y) * scale + height / 2;
      positions[4 * i + 2] = point.z;
      if (normal) point.fromBufferAttribute(normal, i).applyNormalMatrix(normalMatrix);
      else point.set(0, 0, 1);
      positions[4 * i + 3] = material.isMeshBasicMaterial ? 1 : .87 + .13 * Math.max(0, point.dot(light));
    }
    const tint = material.color.toArray();
    for (let k = 0; k < index.count; k += 3) {
      const a = index.getX(k), b = index.getX(k + 1), c = index.getX(k + 2);
      const ax = positions[4*a], ay = positions[4*a+1], bx = positions[4*b], by = positions[4*b+1];
      const cx = positions[4*c], cy = positions[4*c+1];
      const det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
      if (Math.abs(det) < 1e-5 || (!material.side && det > 0)) continue;
      const minX = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - .5)), maxX = Math.min(width - 1, Math.floor(Math.max(ax, bx, cx) - .5));
      const minY = Math.max(0, Math.ceil(Math.min(ay, by, cy) - .5)), maxY = Math.min(height - 1, Math.floor(Math.max(ay, by, cy) - .5));
      for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
        const s = ((by - cy) * (x + .5 - cx) + (cx - bx) * (y + .5 - cy)) / det;
        const t = ((cy - ay) * (x + .5 - cx) + (ax - cx) * (y + .5 - cy)) / det;
        const u = 1 - s - t;
        if (Math.min(s, t, u) < -1e-5) continue;
        const pixel = y * width + x;
        const z = s * positions[4*a+2] + t * positions[4*b+2] + u * positions[4*c+2];
        if (z < depth[pixel]) continue;
        let sample = 0;
        if (texture && uv) {
          const projX = s * uv.getX(a) + t * uv.getX(b) + u * uv.getX(c);
          const projY = s * uv.getY(a) + t * uv.getY(b) + u * uv.getY(c);
          sample = (Math.floor((projY - Math.floor(projY)) * texture.height) * texture.width
            + Math.floor((projX - Math.floor(projX)) * texture.width)) * texture.channels;
        }
        const alpha = (texture?.channels === 4 ? texture.pixels[sample+3] : 255) * material.opacity;
        if (alpha < Math.max(1, material.alphaTest * 255) || (material.transparent && alpha < 80)) continue;
        depth[pixel] = z;
        const shade = s * positions[4*a+3] + t * positions[4*b+3] + u * positions[4*c+3];
        for (let channel = 0; channel < 3; channel++) {
          output[4*pixel+channel] = Math.min(255, (texture?.pixels[sample+channel] ?? 255) * tint[channel] ** (1/2.2) * shade);
        }
        output[4*pixel+3] = material.transparent ? alpha : 255;
      }
    }
  });
  assert.ok(output.some((value, index) => index % 4 === 3 && value), 'Empty portrait');
  return encodePng(output);
}

const light = new Vector3(-.28, .54, .79).normalize();
const server = await createServer({ root: desktop, configFile: false, envDir: false,
  server: { middlewareMode: true, watch: null, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true } });
try {
  const { loadGltfAsset } = await server.ssrLoadModule('/src/renderer/rendering/gltf-asset.ts');
  const { prepareGltfAvatar } = await server.ssrLoadModule('/src/renderer/rendering/gltf-animation.ts');
  const { EmbeddedMotions } = await server.ssrLoadModule('/src/renderer/rendering/gltf-embedded-motions.ts');
  const { validateEmbeddedGlb } = await server.ssrLoadModule('/src/shared/embedded-glb.ts');
  const { signal } = new AbortController();
  for (const { characterId, outfits } of config) {
    for (const [id] of outfits) {
      const bytes = new Uint8Array(readFileSync(join(desktop, 'model-library', characterId, id, 'model.glb')));
      try { validateEmbeddedGlb(bytes, girlsFrontline2); }
      catch (error) { console.error(characterId + '/' + id, error.stack); process.exitCode = 1; continue; }
      const target = join(desktop, 'src/renderer/asset-packs/model-portraits', characterId, id + '.png');
      if (validateOnly || id.startsWith('spine-') || (!refresh && existsSync(target))) continue;
      let model;
      let motion;
      try {
        model = await loadGltfAsset(bytes.buffer, signal, girlsFrontline2);
        const avatar = prepareGltfAvatar(model.model, { girlsFrontline2 });
        if (girlsFrontline2) {
          avatar.animate({ seconds: 0, dt: 0, lookX: 0, lookY: 0, base: 'idle', still: true, mouth: 0 });
          motion = new EmbeddedMotions(model.model, model.animations, avatar.idleFits);
          if (motion.idle) motion.pose(motion.idle, .4, true);
        }
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, drawAvatar(avatar.avatar));
        console.log(characterId + '/' + id);
      } catch (error) {
        console.error(characterId + '/' + id, error.stack);
        process.exitCode = 1;
      } finally {
        motion?.dispose();
        model?.dispose();
      }
    }
  }
} finally {
  await server.close();
}
