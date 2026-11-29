<script setup lang="ts">
import { computed } from 'vue';
import type { PetSnapshot } from '@pet-desktop/contracts';
import { modelCharacter, modelOutfit, modelOutfits } from '../../asset-packs/model-outfit-portraits';
import PetPortrait from '../../shared/PetPortrait.vue';
import { useAppStore } from '../../shared/store';

const props = defineProps<{ pet: PetSnapshot }>();
const emit = defineEmits<{ manage: [name: string] }>();
const store = useAppStore();
const character = computed(() => modelCharacter(props.pet.characterId));
const activeOutfit = computed(() => modelOutfit(props.pet.characterId, props.pet.outfitId)?.outfitId);
const outfits = computed(() => modelOutfits(props.pet.characterId));
const canChange = computed(() => store.ready && !store.loading && !store.busy);

function selectOutfit(outfitId: string, label: string): void {
  if (!canChange.value || outfitId === activeOutfit.value) return;
  void store.dispatch({ type: 'PET_SET_OUTFIT', payload: { petId: props.pet.petId, outfitId } }, `已选用「${label}」`);
}
</script>

<template>
  <section v-if="character" class="panel outfit-panel" :aria-label="`${pet.nickname}的服装`">
    <header><h3>服装</h3><button type="button" class="text-button" @click="emit('manage', character.displayName)">管理模型</button></header>
    <p v-if="!outfits.length" class="small muted">该角色没有可用的本地模型。</p>
    <div v-else class="outfit-list">
      <button v-for="outfit in outfits" :key="outfit.outfitId" class="outfit-choice" type="button"
        :data-outfit-id="outfit.outfitId" :aria-pressed="outfit.outfitId === activeOutfit"
        :disabled="!canChange || outfit.outfitId === activeOutfit" @click="selectOutfit(outfit.outfitId, outfit.label)">
        <div class="outfit-preview"><PetPortrait :character-id="character.characterId" :outfit-id="outfit.outfitId" paused /></div>
        <span>{{ outfit.label }}</span>
        <small v-if="outfit.outfitId === activeOutfit">已穿戴</small>
      </button>
    </div>
  </section>
</template>

<style scoped>
.outfit-panel { display: grid; gap: 8px; padding: 13px 15px; min-width: 0; }
h3 { margin: 0; font-size: 14px; }
header { display: flex; justify-content: space-between; align-items: center; }
.outfit-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 96px), 1fr)); gap: 7px; }
.outfit-choice { display: grid; grid-template-rows: 70px auto 1em; gap: 3px; min-width: 0; padding: 5px 5px 7px; color: var(--text); font: inherit; font-size: 11px; text-align: center; border: 1px solid var(--border); border-radius: 8px; background: #382e38; cursor: pointer; overflow-wrap: anywhere; }
.outfit-preview { background: radial-gradient(ellipse, #6b5966, #392d39 72%); border-radius: 5px; min-width: 0; }
.outfit-choice[aria-pressed="true"], .outfit-choice:not(:disabled):hover, .outfit-choice:focus-visible { outline: 1px solid var(--gold); }
.outfit-choice[aria-pressed="true"] { cursor: default; }
.outfit-choice:disabled:not([aria-pressed="true"]) { opacity: .65; cursor: default; }
small { color: var(--gold); }
</style>
