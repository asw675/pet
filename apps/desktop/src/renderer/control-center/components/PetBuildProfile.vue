<script setup lang="ts">
import { computed } from 'vue';
import { RouterLink } from 'vue-router';
import type { BattleStats, InventoryPage, PetAttributes } from '@pet-desktop/contracts/inventory';
import { equipmentName, equipmentSlots, slotLabel } from '../../shared/inventory-view-policy';
import Icon from './Icon.vue';

const props = defineProps<{
  petId: string;
  inventory: InventoryPage | null;
  error: string | null;
}>();
const emit = defineEmits<{ retry: [] }>();
const build = computed(() => props.inventory?.pets.find(pet => pet.petId === props.petId));
const loadout = computed(() => {
  const page = props.inventory;
  const pet = build.value;
  if (!page || !pet) return null;
  return equipmentSlots.map(slot => {
    const binding = pet.equipped.find(entry => entry.slot === slot);
    const instance = binding && page.instances.find(item => item.instanceId === binding.instanceId);
    return { slot, name: instance ? equipmentName(page, instance) : null, enhancement: instance?.enhancement ?? 0 };
  });
});

const attributes = [
  ['strength', '力量'], ['intelligence', '智力'], ['technique', '技巧'], ['speed', '速度'],
] as const satisfies readonly (readonly [keyof PetAttributes, string])[];
const battleStats = [
  ['hp', '战斗生命'], ['atk', '攻击'], ['def', '防御'], ['luk', '幸运'],
] as const satisfies readonly (readonly [keyof BattleStats, string])[];
</script>

<template>
  <section class="panel pet-build-profile">
    <div class="build-title">
      <h3>战斗属性</h3>
      <span v-if="build" class="subtle-tag">战力 {{ build.battlePower }}</span>
    </div>
    <template v-if="build">
      <dl v-if="build.attributes" class="primary-attributes">
        <div v-for="[key, label] in attributes" :key="key">
          <dt>{{ label }}</dt><dd>{{ build.attributes[key] }}</dd>
        </div>
      </dl>
      <p v-else class="small muted">暂无这位伙伴的进阶属性。</p>
      <dl v-if="build.stats" class="derived-stats">
        <div v-for="[key, label] in battleStats" :key="key">
          <dt>{{ label }}</dt><dd>{{ build.stats[key] }}</dd>
        </div>
      </dl>
      <div class="equipment-heading">
        <h4>装备槽</h4>
        <RouterLink class="text-button" :to="{ path: '/inventory', query: { pet: petId } }"><Icon name="bag" /> 管理装备</RouterLink>
      </div>
      <dl v-if="loadout" class="equipment-slots">
        <div v-for="entry in loadout" :key="entry.slot" :class="{ vacant: entry.name === null }">
          <dt>{{ slotLabel[entry.slot] }}</dt>
          <dd>{{ entry.name ?? '空槽' }}<span v-if="entry.enhancement"> +{{ entry.enhancement }}</span></dd>
        </div>
      </dl>
    </template>
    <div v-else-if="error" class="build-unavailable" role="status">
      <p>暂时无法读取属性和装备。</p>
      <button class="text-button" type="button" @click="emit('retry')">重新读取</button>
    </div>
    <p v-else class="small muted" role="status">正在读取属性和装备…</p>
  </section>
</template>

<style scoped>
.pet-build-profile { display: grid; gap: 10px; padding: 13px 15px; min-width: 0; }
.build-title, .equipment-heading { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
h3, h4 { color: var(--text); font-size: 13px; }
.equipment-heading { border-top: 1px solid var(--border); padding-top: 9px; }
.equipment-heading a { display: inline-flex; align-items: center; gap: 4px; text-decoration: none; }
.primary-attributes, .derived-stats, .equipment-slots { display: grid; gap: 5px; margin: 0; }
.primary-attributes, .derived-stats { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.primary-attributes > div, .equipment-slots > div { border: 1px solid var(--border); border-radius: 7px; padding: 6px; }
.primary-attributes > div { background: #382d30; text-align: center; }
dt { font-size: 10px; color: var(--muted); }
dd { margin: 2px 0 0; overflow-wrap: anywhere; font-weight: 700; }
.primary-attributes dd { color: var(--gold); font-size: 17px; font-variant-numeric: tabular-nums; }
.derived-stats { text-align: center; }
.derived-stats dd { color: var(--text); font-size: 12px; }
.equipment-slots { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.equipment-slots dd { color: var(--text); font-size: 11px; }
.equipment-slots dd span { color: var(--gold); white-space: nowrap; }
.equipment-slots .vacant dd { color: var(--muted); font-weight: 400; }
.build-unavailable { display: flex; justify-content: space-between; align-items: center; gap: 6px; }
.build-unavailable p { font-size: 11px; color: var(--muted); }
</style>
