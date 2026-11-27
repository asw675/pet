import { describe, expect, it } from 'vitest';
import { domainCommandSchema, petSkillSlotsSchema } from '../src/index.js';

describe('skill loadout contracts', () => {
  it('accepts exactly three slots including empty ones and refuses duplicate assignments', () => {
    expect(petSkillSlotsSchema.parse(['STARFLARE', null, 'KEEN_SHOT'])).toEqual(['STARFLARE', null, 'KEEN_SHOT']);
    expect(petSkillSlotsSchema.safeParse(['STARFLARE', null]).success).toBe(false);
    expect(petSkillSlotsSchema.safeParse(['STARFLARE', 'STARFLARE', null]).success).toBe(false);
  });

  it('requires a current revision, declared slot and valid skill ID for equip or clear', () => {
    const expected = { type: 'PET_SET_SKILL', commandId: 'skills-test', issuedAt: 100, expectedRevision: 4,
      payload: { petId: 'pet-test', slot: 3, skillId: null } };
    expect(domainCommandSchema.parse(expected)).toEqual(expected);
    expect(domainCommandSchema.safeParse({ ...expected, expectedRevision: undefined }).success).toBe(false);
    expect(domainCommandSchema.safeParse({ ...expected, payload: { ...expected.payload, slot: 4 } }).success).toBe(false);
    expect(domainCommandSchema.safeParse({ ...expected, payload: { ...expected.payload, skillId: 'unknown' } }).success).toBe(false);
  });
});
