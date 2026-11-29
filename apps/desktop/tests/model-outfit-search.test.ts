import { expect, test } from 'vitest';
import { libraryCharacters, matchesModelOutfitSearch } from '../src/shared/model-library-selection';

test('finds numbered dorm outfits by their Chinese label, English aliases and existing outfit IDs', () => {
  const commander = libraryCharacters.get('gf2-commanderfemale')!;
  const outfit = commander.outfits.find(candidate => candidate.outfitId === 'outfit-01')!;
  const row = { ...outfit, characterId: commander.characterId, displayName: commander.displayName };
  expect(row.label).toContain('宿舍');
  for (const query of ['少前 ２ 宿舍', '少前 2 dorm', 'BEDROOM 指挥官', 'outfit-01 女']) {
    expect(matchesModelOutfitSearch(row, query)).toBe(true);
  }
  expect(matchesModelOutfitSearch({ ...row, label: '少前 2 · 默认外观', outfitId: 'default' }, 'bedroom')).toBe(false);
});

test('lists complete GF2 characters and leaves standalone props and vehicles out of the model library', () => {
  expect(libraryCharacters.get('gf2-ots14')?.outfits.some(outfit => outfit.outfitId === 'dorm')).toBe(true);
  expect(libraryCharacters.has('gf2-springfield')).toBe(true);
  for (const id of ['gf2-apron', 'gf2-mop', 'gf2-tx-golyat', 'gf2-none-tank']) {
    expect(libraryCharacters.has(id)).toBe(false);
  }
  expect(libraryCharacters.has('aegir')).toBe(true);
});
