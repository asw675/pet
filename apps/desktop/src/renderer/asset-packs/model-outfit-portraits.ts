import { modelRoster } from '@pet-desktop/domain/model-roster';

const portraits = import.meta.glob<string>('./model-portraits/*/*.png', {
  query: '?inline', import: 'default',
});
const characters = new Map(modelRoster.map(character => [character.characterId, character]));

export function modelCharacter(characterId: string) {
  return characters.get(characterId);
}

export function modelOutfit(characterId: string, outfitId?: string) {
  const character = modelCharacter(characterId);
  return character?.outfits.find(outfit => outfit.outfitId === (outfitId ?? character.defaultOutfitId));
}

export async function loadModelPortrait(characterId: string, outfitId?: string): Promise<string | undefined> {
  const outfit = modelOutfit(characterId, outfitId);
  if (!outfit) return undefined;
  return portraits[`./model-portraits/${characterId}/${outfit.outfitId}.png`]?.();
}
