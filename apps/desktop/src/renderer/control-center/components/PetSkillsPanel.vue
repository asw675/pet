<script setup lang="ts">
import { computed } from 'vue';
import { skillIdSchema } from '@pet-desktop/contracts';
import type { PetSnapshot, SkillId, SkillSlotNumber } from '@pet-desktop/contracts';
import { BATTLE_SKILL_DETAILS, BATTLE_SKILLS_V3 } from '@pet-desktop/domain/battle-v3';
import { useAppStore } from '../../shared/store';

const props = defineProps<{ pet: PetSnapshot }>();
const store = useAppStore();
const slotNumbers = [1, 2, 3] as const;
const currentPet = computed(() => store.snapshot?.pets.find(pet => pet.petId === props.pet.petId));
const canEdit = computed(() => store.ready && !store.loading && !store.busy && !!currentPet.value?.skillSlots);

function skillAt(slot: SkillSlotNumber): SkillId | null {
  return props.pet.skillSlots?.[slot - 1] ?? null;
}

function optionDisabled(slot: SkillSlotNumber, skill: SkillId): boolean {
  return !props.pet.availableSkills?.includes(skill) || (skillAt(slot) !== skill && !!props.pet.skillSlots?.includes(skill));
}

function setSkill(slot: SkillSlotNumber, event: Event): void {
  if (!(event.target instanceof HTMLSelectElement)) return;
  const selected = event.target.value;
  event.target.value = skillAt(slot) ?? '';
  const result = skillIdSchema.safeParse(selected);
  if (!canEdit.value || (selected !== '' && (!result.success || optionDisabled(slot, result.data)))) return;
  const skillId = result.success ? result.data : null;
  if (skillId === skillAt(slot)) return;
  void store.dispatch({ type: 'PET_SET_SKILL', payload: { petId: props.pet.petId, slot, skillId } }, '已保存技能槽。');
}
</script>

<template>
  <section v-if="pet.skillSlots" class="pet-skill-slots" :aria-label="`${pet.nickname}的技能槽`">
    <h3>技能槽</h3>
    <p v-if="pet.presence !== 'HOME'" class="small muted">此处的改动用于下一次旅程。</p>
    <ul>
      <li v-for="slot in slotNumbers" :key="slot">
        <label>
          <span>技能槽 {{ slot }}</span>
          <select :value="skillAt(slot) ?? ''" :data-skill-slot="slot" :disabled="!canEdit" @change="setSkill(slot, $event)">
            <option value="">空槽</option>
            <option v-for="skill in BATTLE_SKILLS_V3" :key="skill" :value="skill" :disabled="optionDisabled(slot, skill)">
              {{ BATTLE_SKILL_DETAILS[skill].label }}{{ !pet.availableSkills?.includes(skill) ? ` · Lv.${BATTLE_SKILL_DETAILS[skill].learnLevel}解锁` : '' }}
            </option>
          </select>
        </label>
        <small v-if="skillAt(slot)" class="muted">{{ BATTLE_SKILL_DETAILS[skillAt(slot)!].description }}</small>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.pet-skill-slots { display: grid; gap: 9px; }
h3 { margin: 0; font-size: 15px; }
p { margin: 0; }
ul { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 145px), 1fr)); gap: 8px; list-style: none; margin: 0; padding: 0; }
li { display: grid; align-content: start; gap: 6px; min-width: 0; padding: 9px 10px; border: 1px solid var(--border); border-radius: 8px; }
label { display: grid; gap: 6px; font-size: 12px; min-width: 0; }
select { width: 100%; min-width: 0; }
small { font-size: 11px; line-height: 1.45; }
</style>
