import { shallowRef } from 'vue';
import type { ModelLibraryState } from '../../shared/model-outfit-ipc';
import type { DesktopBridge } from '../../shared/protocol';
import { availableOutfit, availableOutfits, libraryCharacters, missingModelKeys } from '../../shared/model-library-selection';

const portraits = import.meta.glob<string>('./model-portraits/*/*.png', {
  query: '?inline', import: 'default',
});
const state = shallowRef<{ revision: number; missing: ReadonlySet<string> }>();

export function acceptModelLibraryState(value: ModelLibraryState): void {
  if (state.value && value.revision <= state.value.revision) return;
  state.value = { revision: value.revision, missing: missingModelKeys(value.missing) };
}

export function connectModelLibrary(bridge: DesktopBridge | undefined): (() => void) | undefined {
  if (!bridge) return undefined;
  let active = true;
  const stop = bridge.subscribeModelLibraryChanged(acceptModelLibraryState);
  void bridge.getModelLibraryState().then(result => {
    if (active && result) acceptModelLibraryState(result);
  });
  return () => { active = false; stop(); };
}

const noMissingModels: ReadonlySet<string> = new Set();

export function modelCharacter(characterId: string) {
  return libraryCharacters.get(characterId);
}

export function modelOutfits(characterId: string) {
  const character = modelCharacter(characterId);
  return character ? availableOutfits(character, state.value?.missing ?? noMissingModels) : [];
}

export function modelOutfit(characterId: string, outfitId?: string) {
  const character = modelCharacter(characterId);
  return character && availableOutfit(character, outfitId, state.value?.missing ?? noMissingModels);
}

export async function loadModelPortrait(characterId: string, outfitId?: string): Promise<string | undefined> {
  const outfit = modelOutfit(characterId, outfitId);
  if (!outfit) return undefined;
  return portraits[`./model-portraits/${characterId}/${outfit.outfitId}.png`]?.();
}
