import type { AppSnapshot, PetSnapshot } from '@pet-desktop/contracts';

export function historyPets(snapshot: AppSnapshot | null | undefined): readonly PetSnapshot[] {
  if (!snapshot) return [];
  return [...snapshot.pets, ...(snapshot.archivedPets ?? [])];
}
