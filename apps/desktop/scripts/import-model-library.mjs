import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const desktop = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const library = join(desktop, 'model-library');
const output = resolve(desktop, '../../packages/domain/src/model-roster.ts');
const config = JSON.parse(readFileSync(join(desktop, 'scripts/model-library-identities.json'), 'utf8'));
const mmd = JSON.parse(readFileSync(join(desktop, 'scripts/mmd-library-identities.json'), 'utf8'));
const girlsFrontline2 = JSON.parse(readFileSync(join(desktop, 'scripts/girls-frontline-2-identities.json'), 'utf8'));
const shortId = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const exportedFile = /--[0-9a-f]{12}\.glb$/u;

function argv() {
  const { positionals, values } = parseArgs({ allowPositionals: true,
    options: { check: { type: 'boolean', default: false }, 'wuthering-waves': { type: 'string' } } });
  if (positionals.length !== 1) {
    throw new Error('Usage: node apps/desktop/scripts/import-model-library.mjs <AzurLane-3D-Models> [--wuthering-waves <WutheringWaves-Models>] [--check]');
  }
  return { source: realpathSync(positionals[0]), waves: values['wuthering-waves'] && realpathSync(values['wuthering-waves']), check: values.check };
}

function contained(root, file) {
  const path = realpathSync(file);
  const local = relative(root, path);
  if (!local || local === '..' || local.startsWith('..' + sep) || isAbsolute(local)) {
    throw new Error('File is outside its source root: ' + basename(file));
  }
  return path;
}

function modelFiles(folder) {
  return readdirSync(folder, { withFileTypes: true })
    .filter(entry => entry.isFile() && exportedFile.test(entry.name))
    .map(entry => ({ stem: entry.name.replace(exportedFile, ''), path: join(folder, entry.name) }));
}

function stageDirectory(...segments) {
  let directory = library;
  for (const segment of ['', ...segments]) {
    directory = join(directory, segment);
    mkdirSync(directory, { recursive: true });
    if (relative(directory, realpathSync(directory))) throw new Error('Unexpected staged model directory: ' + basename(directory));
  }
  return directory;
}

function inspect(bytes) {
  if (bytes.length < 28 || bytes.readUInt32LE(0) !== 0x46546c67 || bytes.readUInt32LE(4) !== 2
    || bytes.readUInt32LE(8) !== bytes.length || bytes.readUInt32LE(16) !== 0x4e4f534a) {
    throw new Error('Invalid GLB header');
  }
  const headerSize = bytes.readUInt32LE(12);
  if (headerSize < 4 || headerSize > bytes.length - 28 || headerSize % 4) throw new Error('Invalid GLB JSON chunk');
  const model = JSON.parse(bytes.toString('utf8', 20, 20 + headerSize));
  if (!Array.isArray(model.meshes) || !model.meshes.length || !Array.isArray(model.images) || !model.images.length
    || model.buffers?.length !== 1 || model.buffers[0].uri !== undefined
    || model.images.some(image => image.uri !== undefined || image.mimeType !== 'image/png' || !Number.isInteger(image.bufferView))) {
    throw new Error('Expected a textured self-contained GLB');
  }
  return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

function collect(source, waves) {
  const characters = new Map();
  function add(characterId, displayName, outfit) {
    if (!shortId.test(characterId) || !shortId.test(outfit.outfitId)) throw new Error('Invalid roster ID');
    const character = characters.get(characterId) ?? { characterId, displayName, outfits: [] };
    if (character.displayName !== displayName || character.outfits.some(current => current.outfitId === outfit.outfitId)) {
      throw new Error('Duplicate or conflicting character appearance: ' + characterId + '/' + outfit.outfitId);
    }
    character.outfits.push(outfit);
    characters.set(characterId, character);
  }

  const island = join(source, 'island', 'characters');
  for (const entry of readdirSync(island, { withFileTypes: true })) {
    const code = entry.name;
    if (!entry.isDirectory() || !/^\d+$/u.test(code)) continue;
    const identity = config.island[code];
    if (!identity) throw new Error('Unclassified island character: ' + code);
    const { characterId, displayName, variant, labels = {} } = identity;
    for (const file of modelFiles(join(island, code))) {
      const exact = new RegExp('^pre_char_' + code + '_(\\d+)$', 'u').exec(file.stem);
      if (!exact) continue;
      const suffix = variant ?? exact[1];
      add(characterId, displayName, { outfitId: 'island-' + suffix, source: 'island',
        label: labels[suffix] ?? (suffix === '00' ? '岛屿 · 默认外观' : '岛屿 · 外观 ' + suffix),
        path: contained(source, file.path) });
    }
  }

  const dorm = join(source, 'dorm3d', 'characters');
  for (const [folder, { characterId, displayName, outfits }] of Object.entries(config.dorm)) {
    const candidates = modelFiles(join(dorm, folder));
    for (const [outfitId, label, stem] of outfits) {
      const selection = candidates.filter(file => file.stem === stem);
      if (selection.length !== 1) throw new Error('Missing or duplicate dorm appearance: ' + folder + '/' + stem);
      add(characterId, displayName, { outfitId: 'dorm-' + outfitId, label, source: 'dorm3d',
        path: contained(source, selection[0].path) });
    }
  }

  if (!characters.size) throw new Error('No characters were found');
  const previous = join(desktop, 'src/renderer/asset-packs/builtin');
  const aegir = characters.get('aegir');
  for (const [outfitId, pack] of [['island-00', 'aegir-island'], ['dorm-noshoes', 'aegir-dorm']]) {
    const outfit = aegir?.outfits.find(item => item.outfitId === outfitId);
    if (!outfit) throw new Error('The Aegir migration appearance is missing: ' + outfitId);
    outfit.path = contained(previous, join(previous, pack, 'assets/model.glb'));
  }

  for (const [characterId, { displayName, folder, outfits }] of Object.entries(config.wutheringWaves)) {
    for (const [outfitId, label, filename, expectedSha256] of outfits) {
      const staged = join(library, characterId, outfitId, 'model.glb');
      if (!waves && !existsSync(staged)) {
        throw new Error('Missing ' + filename + '. Supply --wuthering-waves <WutheringWaves-Models> to stage this outfit.');
      }
      const path = waves ? contained(waves, join(waves, '角色', folder, filename)) : contained(library, staged);
      add(characterId, displayName, { outfitId, label, source: 'wuthering-waves', path, expectedSha256 });
    }
  }
  for (const { characterId, displayName, outfits } of mmd) {
    for (const [outfitId, label] of outfits) {
      const staged = join(library, characterId, outfitId, 'model.glb');
      if (!existsSync(staged)) {
        throw new Error('Missing ' + characterId + '/' + outfitId + '. Run convert-mmd-library.py with the MMD collection directory first.');
      }
      add(characterId, displayName, { outfitId, label, path: contained(library, staged),
        source: outfitId.startsWith('spine-') ? 'mmd-spine-preview' : 'mmd' });
    }
  }
  for (const { characterId, displayName, outfits } of girlsFrontline2) {
    for (const [outfitId, label] of outfits) {
      const staged = join(library, characterId, outfitId, 'model.glb');
      if (!existsSync(staged)) {
        throw new Error('Missing ' + characterId + '/' + outfitId + '. Run convert-girls-frontline-2.py with the local exports first.');
      }
      add(characterId, displayName, { outfitId, label, path: contained(library, staged), source: 'girls-frontline-2' });
    }
  }
  return [...characters.values()].sort((left, right) => left.characterId.localeCompare(right.characterId, 'en'));
}

const { source, waves, check } = argv();
const roster = collect(source, waves).map(({ characterId, displayName, outfits }) => {
  const defaultOutfitId = outfits.find(outfit => outfit.outfitId === 'island-00')?.outfitId
    ?? outfits.find(outfit => outfit.outfitId === 'dorm-noshoes')?.outfitId ?? outfits[0].outfitId;
  outfits.sort((left, right) => Number(right.outfitId === defaultOutfitId) - Number(left.outfitId === defaultOutfitId)
    || Number(left.source === 'dorm3d') - Number(right.source === 'dorm3d')
    || left.outfitId.localeCompare(right.outfitId, 'en'));
  return { characterId, displayName, defaultOutfitId, outfits: outfits.map(({ outfitId, label, source: modelSource, path, expectedSha256 }) => {
    const data = readFileSync(path);
    const integrity = inspect(data);
    if (expectedSha256 && integrity.sha256 !== expectedSha256) throw new Error('Unexpected GLB digest: ' + path);
    const target = join(library, characterId, outfitId, 'model.glb');
    if (check) {
      if (!existsSync(target) || !readFileSync(contained(library, target)).equals(data)) {
        throw new Error('Staged model differs from its source: ' + characterId + '/' + outfitId);
      }
    } else {
      stageDirectory(characterId, outfitId);
      if (existsSync(target)) contained(library, target);
      if (relative(path, target) !== '') copyFileSync(path, target);
    }
    return { outfitId, label, source: modelSource, ...integrity };
  }) };
});

const moduleSource = `// Generated by apps/desktop/scripts/import-model-library.mjs.
export interface ModelOutfit {
  readonly outfitId: string;
  readonly label: string;
  readonly source: 'island' | 'dorm3d' | 'wuthering-waves' | 'mmd' | 'mmd-spine-preview' | 'girls-frontline-2';
  readonly bytes: number;
  readonly sha256: string;
}

export interface ModelCharacter {
  readonly characterId: string;
  readonly displayName: string;
  readonly defaultOutfitId: string;
  readonly outfits: readonly ModelOutfit[];
}

export const modelRoster: readonly ModelCharacter[] = ${JSON.stringify(roster, null, 2)};
`;
if (check) {
  if (readFileSync(output, 'utf8').replaceAll('\r\n', '\n') !== moduleSource) throw new Error('Staged roster metadata differs');
} else writeFileSync(output, moduleSource);

const total = roster.flatMap(character => character.outfits);
console.log(`${roster.length} characters, ${total.length} appearances, ${total.reduce((bytes, outfit) => bytes + outfit.bytes, 0)} bytes`);
