<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import islandPortrait from '../asset-packs/builtin/aegir-island/assets/portrait.png?url';
import dormPortrait from '../asset-packs/builtin/aegir-dorm/assets/portrait.png?url';
import { loadModelPortrait, modelOutfit } from '../asset-packs/model-outfit-portraits';

const props = withDefaults(defineProps<{
  characterId: string;
  outfitId?: string | undefined;
  sleeping?: boolean;
  away?: boolean;
  paused?: boolean;
}>(), { sleeping: false, away: false, paused: false });

const portraits = new Map([
  ['aegir-island', islandPortrait],
  ['aegir-dorm', dormPortrait],
]);
const imported = ref<string>();
const portrait = computed(() => imported.value ?? portraits.get(props.characterId));
watch([() => props.characterId, () => modelOutfit(props.characterId, props.outfitId)?.outfitId], ([characterId], _, invalidate) => {
  let live = true;
  invalidate(() => { live = false; });
  imported.value = undefined;
  void loadModelPortrait(characterId, props.outfitId).then(src => {
    if (live) imported.value = src;
  }, () => {});
}, { immediate: true });
</script>

<template>
  <svg class="portrait" :class="{ paused, sleeping, away }" viewBox="0 0 180 184" fill="none" aria-hidden="true">
    <ellipse cx="90" cy="169" rx="46" ry="7" fill="#271d32" opacity=".26" />
    <image v-if="portrait" class="breathe" :href="portrait"
      x="16" y="0" width="148" height="168" preserveAspectRatio="xMidYMax meet" />
    <path v-else fill="#a89bab" opacity=".55" d="M90 44a21 21 0 1 0 0 42 21 21 0 0 0 0-42Zm0 48c-24 0-40 16-40 39v12h80v-12c0-23-16-39-40-39Z" />
    <g v-if="away" stroke="#815a39" stroke-width="2.5">
      <rect x="121" y="120" width="34" height="26" rx="6" fill="#e7b76c" />
      <path d="M132 120v-5q6-7 12 0v5m-23 10h34" />
      <rect x="136" y="126" width="5" height="7" rx="1" fill="#fff0c8" />
    </g>
  </svg>
</template>

<style scoped>
.portrait { display: block; width: 100%; height: 100%; overflow: visible; }
.breathe { transform-box: view-box; transform-origin: 50% 94%; animation: bob 3.8s ease-in-out infinite; }
.sleeping .breathe { animation-duration: 5s; }
.paused .breathe { animation: none; }
@keyframes bob { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-3px); } }
@media (prefers-reduced-motion: reduce) { .breathe { animation: none; } }
</style>
