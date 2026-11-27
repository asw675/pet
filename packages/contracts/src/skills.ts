import { z } from 'zod';

export const skillIdSchema = z.enum(['STARFLARE', 'KEEN_SHOT', 'MECHANICAL_GUARD']);
export type SkillId = z.infer<typeof skillIdSchema>;

export const skillSlotNumberSchema = z.union([z.literal(1), z.literal(2), z.literal(3)]);
export type SkillSlotNumber = z.infer<typeof skillSlotNumberSchema>;

function uniqueSkills(values: (SkillId | null)[]): boolean {
  const occupied = values.filter(skill => skill !== null);
  return new Set(occupied).size === occupied.length;
}

const nullableSkill = skillIdSchema.nullable();
export const petSkillSlotsSchema = z.tuple([nullableSkill, nullableSkill, nullableSkill])
  .refine(uniqueSkills, 'A skill may occupy only one slot');
export type PetSkillSlots = z.infer<typeof petSkillSlotsSchema>;

export const battleSkillLoadoutSchema = z.array(skillIdSchema).max(3)
  .refine(uniqueSkills, 'Frozen battle skills must be distinct');
