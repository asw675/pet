import { computed, ref, watch, type Ref } from 'vue';
import type { AppSnapshot, CharacterCatalogPage } from '@pet-desktop/contracts';

/** Local browsing state. Choosing a profile does not select a new desktop pet. */
export function usePetLibrary(snapshot: Readonly<Ref<AppSnapshot | null>>, catalog: Readonly<Ref<CharacterCatalogPage | null>>) {
  const section = ref<'owned' | 'catalog'>('owned');
  const selectedPetId = ref('');
  const pets = computed(() => snapshot.value?.pets ?? []);
  const pet = computed(() => pets.value.find(candidate => candidate.petId === selectedPetId.value));
  watch(pets, owned => {
    if (!owned.some(candidate => candidate.petId === selectedPetId.value)) {
      selectedPetId.value = owned.find(candidate => candidate.petId === snapshot.value?.primaryPetId)?.petId ?? owned[0]?.petId ?? '';
    }
  }, { immediate: true });

  function openProfile(id: string): void {
    if (!pets.value.some(candidate => candidate.petId === id)) return;
    selectedPetId.value = id;
    section.value = 'owned';
  }

  const catalogSearch = ref('');
  const catalogIndex = ref(0);
  const pageSize = 9;
  const matchingTemplates = computed(() => {
    const query = catalogSearch.value.trim().toLocaleLowerCase();
    return (catalog.value?.rows ?? []).filter(row => `${row.displayName} ${row.characterId}`.toLocaleLowerCase().includes(query));
  });
  const pageCount = computed(() => Math.max(1, Math.ceil(matchingTemplates.value.length / pageSize)));
  const visibleTemplates = computed(() => matchingTemplates.value.slice(catalogIndex.value * pageSize, (catalogIndex.value + 1) * pageSize));
  watch(catalogSearch, () => { catalogIndex.value = 0; });
  watch([catalog, pageCount], ([current, count]) => {
    if (current && catalogIndex.value >= count) catalogIndex.value = count - 1;
  });
  return { section, pets, pet, selectedPetId, openProfile, catalogSearch, catalogIndex, pageCount, matchingTemplates, visibleTemplates };
}
