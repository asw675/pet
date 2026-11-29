import { modelRoster, type ModelCharacter } from '@pet-desktop/domain/model-roster';
import type { ModelOutfitRequest } from './model-outfit-ipc';

export const libraryCharacters = new Map(modelRoster.map(character => [character.characterId, character]));

export function libraryKey(characterId: string, outfitId: string): string {
  return characterId + '/' + outfitId;
}

export function matchesModelOutfitSearch(outfit: {
  displayName: string; characterId: string; label: string; outfitId: string;
}, search: string): boolean {
  const normalize = (value: string) => value.normalize('NFKC').toLocaleLowerCase();
  const terms = normalize(search).trim().split(/\s+/u).filter(Boolean);
  const fields = [outfit.displayName, outfit.characterId, outfit.label, outfit.outfitId].map(normalize);
  if (outfit.label.includes('宿舍')) fields.push('dorm', 'bedroom');
  return terms.every(term => fields.some(field => field.includes(term)));
}

export function missingModelKeys(missing: readonly ModelOutfitRequest[]): ReadonlySet<string> {
  return new Set(missing.map(model => libraryKey(model.characterId, model.outfitId)));
}

export function availableOutfits(character: ModelCharacter, missing: ReadonlySet<string>) {
  return character.outfits.filter(outfit => !missing.has(libraryKey(character.characterId, outfit.outfitId)));
}

export function availableOutfit(character: ModelCharacter, outfitId: string | undefined, missing: ReadonlySet<string>) {
  const wanted = outfitId ?? character.defaultOutfitId;
  const index = character.outfits.findIndex(outfit => outfit.outfitId === wanted);
  if (index < 0) return undefined;
  // Start at the chosen outfit, then continue in the normal wardrobe order.
  for (let offset = 0; offset < character.outfits.length; offset++) {
    const outfit = character.outfits[(index + offset) % character.outfits.length]!;
    if (!missing.has(libraryKey(character.characterId, outfit.outfitId))) return outfit;
  }
  return undefined;
}
