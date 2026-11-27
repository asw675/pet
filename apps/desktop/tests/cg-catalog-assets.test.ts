import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_CG_CATALOG, EVENT_CG_CATALOG, findBuiltinCg, findBuiltinEventCg, serializeCgAssetDescriptor, type CgCatalogEntry,
} from '@pet-desktop/domain/cg-catalog';

const CG_ROOT = fileURLToPath(new URL('../src/renderer/cg-assets/builtin/', import.meta.url));
const characters = ['star-singer', 'fluffy-ranger'] as const;
const GOLDEN: Record<(typeof characters)[number], string> = {
  'star-singer': 'f8fa4c3384d52b707fa8c3f4f63b55e781d541ec207eb521b32a8b79ce713719',
  'fluffy-ranger': 'e60e00265fae34a3e3b2685962e802cfc73f0bf4520e31ab0b197a8d010049fd',
};
const hash = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');

function entryFor(characterId: string): CgCatalogEntry {
  const entry = findBuiltinCg(characterId, 'morning-dew', 'default', '1.0.0');
  if (!entry) throw new Error('Expected immutable 1.0.0 CG entry');
  return entry;
}

describe('Retired CG metadata and asset removal', () => {
  it('preserves the two separate historical travel descriptors', () => {
    expect(BUILTIN_CG_CATALOG).toHaveLength(2);
    expect(Object.isFrozen(BUILTIN_CG_CATALOG)).toBe(true);
    expect(BUILTIN_CG_CATALOG.map((entry) => entry.characterId).sort()).toEqual([...characters].sort());
    for (const entry of BUILTIN_CG_CATALOG) {
      expect(Object.isFrozen(entry)).toBe(true);
      expect(Object.isFrozen(entry.license)).toBe(true);
      expect(Object.isFrozen(entry.image)).toBe(true);
      expect(Object.isFrozen(entry.thumbnail)).toBe(true);
      expect(entry.routeId).toBe('morning-dew-meadow');
      expect(entry.cgId).toBe('morning-dew');
      expect(entry.eventDefId).toBe('dew-postcard');
      expect(entry.variant).toBe('default');
      expect(entry.assetVersion).toBe('1.0.0');
      expect(entry.rarity).toBe('COMMON');
      expect(entry.license).toEqual({ owner: 'Pet Desktop', reference: 'original-poc-fixture' });
      expect(entry.title.length).toBeGreaterThan(0);
      expect(entry.caption.length).toBeGreaterThan(0);
      expect(entry.hint.length).toBeGreaterThan(0);
      expect(Object.keys(entry.image).sort()).toEqual(['bytes', 'sha256']);
      expect(Object.keys(entry.thumbnail).sort()).toEqual(['bytes', 'sha256']);
    }
  });

  it('exactly resolves an older version pin instead of redirecting missing versions to latest', () => {
    for (const id of characters) {
      expect(findBuiltinCg(id, 'morning-dew')).toBe(entryFor(id));
      expect(findBuiltinCg(id, 'morning-dew', 'default', '1.0.0')).toBe(entryFor(id));
      expect(findBuiltinCg(id, 'morning-dew', 'default', '0.9.0')).toBeUndefined();
      expect(findBuiltinCg(id, 'morning-dew', 'default', '1.0.1')).toBeUndefined();
      expect(findBuiltinCg(id, 'morning-dew', 'unknown')).toBeUndefined();
      expect(findBuiltinCg(id, 'unknown-cg')).toBeUndefined();
    }
    expect(findBuiltinCg('unknown', 'morning-dew')).toBeUndefined();
    expect(findBuiltinCg('../../', 'morning-dew')).toBeUndefined();
  });

  it.each(characters)('%s canonical descriptor includes both file identities and has a verified golden hash', (id) => {
    const entry = entryFor(id);
    const descriptor = serializeCgAssetDescriptor(entry);
    expect(Object.keys(JSON.parse(descriptor))).toEqual([
      'characterId', 'cgId', 'variant', 'routeId', 'eventDefId', 'assetVersion',
      'rarity', 'title', 'hint', 'caption', 'license', 'image', 'thumbnail',
    ]);
    // Independent ordered JSON representation locks the algorithm, not just
    // equivalence to whatever the shared serialization helper currently emits.
    const canonical = JSON.stringify({
      characterId: entry.characterId,
      cgId: entry.cgId,
      variant: entry.variant,
      routeId: entry.routeId,
      eventDefId: entry.eventDefId,
      assetVersion: entry.assetVersion,
      rarity: entry.rarity,
      title: entry.title,
      hint: entry.hint,
      caption: entry.caption,
      license: { owner: entry.license.owner, reference: entry.license.reference },
      image: { bytes: entry.image.bytes, sha256: entry.image.sha256 },
      thumbnail: { bytes: entry.thumbnail.bytes, sha256: entry.thumbnail.sha256 },
    });
    expect(descriptor).toBe(canonical);
    expect(hash(Buffer.from(descriptor, 'utf8'))).toBe(entry.assetHash);
    expect(entry.assetHash).toBe(GOLDEN[id]);
    expect(hash(serializeCgAssetDescriptor({ ...entry, thumbnail: { ...entry.thumbnail, bytes: entry.thumbnail.bytes + 1 } }))).not.toBe(entry.assetHash);
    expect(hash(serializeCgAssetDescriptor({ ...entry, caption: entry.caption + '。' }))).not.toBe(entry.assetHash);
    expect(hash(serializeCgAssetDescriptor({ ...entry, license: { ...entry.license, reference: 'different' } }))).not.toBe(entry.assetHash);
  });

  it('retains distinct identities for the two historical travel scenes', () => {
    const a = entryFor('star-singer');
    const b = entryFor('fluffy-ranger');
    expect(a.image.sha256).not.toBe(b.image.sha256);
    expect(a.thumbnail.sha256).not.toBe(b.thumbnail.sha256);
    expect(a.assetHash).not.toBe(b.assetHash);
    expect(a.caption).not.toBe(b.caption);
  });
  it('does not bundle the retired travel CG files', () => {
    for (const entry of BUILTIN_CG_CATALOG) {
      const dir = join(CG_ROOT, entry.characterId, entry.cgId, entry.variant, entry.assetVersion);
      expect(existsSync(join(dir, 'image.png'))).toBe(false);
      expect(existsSync(join(dir, 'thumbnail.png'))).toBe(false);
    }
  });

  it('preserves event CG descriptors without shipping retired scenes', () => {
    expect(EVENT_CG_CATALOG).toHaveLength(2);
    for (const entry of EVENT_CG_CATALOG) {
      expect(findBuiltinEventCg(entry.characterId, entry.cgId, entry.variant, entry.assetVersion)).toBe(entry);
      expect(findBuiltinEventCg(entry.characterId, entry.cgId, entry.variant, '0.9.0')).toBeUndefined();
      expect(findBuiltinCg(entry.characterId, entry.cgId)).toBeUndefined();
      expect(hash(serializeCgAssetDescriptor(entry))).toBe(entry.assetHash);
      const dir = join(CG_ROOT, entry.characterId, entry.cgId, entry.variant, entry.assetVersion);
      expect(existsSync(join(dir, 'image.png'))).toBe(false);
      expect(existsSync(join(dir, 'thumbnail.png'))).toBe(false);
      expect(entry.image.sha256).not.toBe(entryFor(entry.characterId).image.sha256);
    }
  });
});
