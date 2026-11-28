/** Pure, versioned character definitions. This catalog is not a pet instance,
 * inventory, asset-license store, or AI provider configuration. */
import { modelRoster } from '#model-roster';

export const CHARACTER_CATALOG_VERSION = 4 as const;
export const MAX_OWNED_PETS = 200;
export const MAX_INSTANCES_PER_CHARACTER = 1; // V1 product rule, not an instance ID constraint.
export const MAX_CHARACTER_NICKNAME_LENGTH = 80; // UTF-16 units, consistent with petSnapshot.

export interface BattleStats {
  readonly hp: number;
  readonly atk: number;
  readonly def: number;
  readonly spd: number;
  readonly luk: number;
}

export interface CharacterProgressionProfile {
  /** The original travel POC's scalar power, retained for existing starter compatibility. */
  readonly basePower: number;
  readonly baseStats: BattleStats;
  /** Additive growth for each level above the initial Lv.1. */
  readonly growthPerLevel: BattleStats;
}

export type CharacterProfession = 'MAGE' | 'RANGER' | 'MECHANICAL_SUPPORT';

export type CharacterUnlockRequirement =
  | { readonly kind: 'STARTER' }
  | { readonly kind: 'FREE' }
  | { readonly kind: 'EXPLORATION_COINS'; readonly requiredSettledTrips: number; readonly coinCost: number };

export interface CharacterPersonality {
  readonly summary: string;
  readonly traits: readonly string[];
  readonly likes: readonly string[];
  readonly speechStyle: string;
}

export interface CharacterDefinition extends CharacterProgressionProfile {
  readonly characterId: string;
  readonly displayName: string;
  readonly species: string;
  readonly profession: CharacterProfession;
  readonly professionLabel: string;
  readonly background: string;
  readonly personality: CharacterPersonality;
  /** Stable internal style hint only; no TTS engine, voice asset or external provider ID. */
  readonly voiceStyleId: string;
  readonly adventureFocus: readonly string[];
  readonly unlock: CharacterUnlockRequirement;
}

function immutableCharacter(definition: CharacterDefinition): CharacterDefinition {
  return Object.freeze({
    ...definition,
    baseStats: Object.freeze({ ...definition.baseStats }),
    growthPerLevel: Object.freeze({ ...definition.growthPerLevel }),
    personality: Object.freeze({
      ...definition.personality,
      traits: Object.freeze([...definition.personality.traits]),
      likes: Object.freeze([...definition.personality.likes]),
    }),
    adventureFocus: Object.freeze([...definition.adventureFocus]),
    unlock: Object.freeze({ ...definition.unlock }),
  });
}

/** The playable appearances. Their growth and skill profiles preserve the two
 * starter roles from earlier saves. */
const legacyAegirDefinitions: readonly CharacterDefinition[] = Object.freeze([
  immutableCharacter({
    characterId: 'aegir-island',
    displayName: '埃吉尔·岛屿',
    species: '埃吉尔',
    profession: 'MAGE',
    professionLabel: '探索者',
    background: '岛屿造型的埃吉尔，喜欢出门探索，并把沿途的发现写进笔记。',
    personality: {
      summary: '沉着、自信，对旅途中的新鲜事物保持好奇。',
      traits: ['沉着', '自信', '好奇'],
      likes: ['海边散步', '记录探索见闻', '寻找遗迹中的故事'],
      speechStyle: '语气从容，乐于分享观察到的细节。',
    },
    voiceStyleId: 'voice.aegir-island',
    adventureFocus: ['魔法输出', '探索特殊事件'],
    basePower: 30,
    baseStats: { hp: 75, atk: 22, def: 12, spd: 14, luk: 16 },
    growthPerLevel: { hp: 8, atk: 4, def: 2, spd: 2, luk: 2 },
    unlock: { kind: 'STARTER' },
  }),
  immutableCharacter({
    characterId: 'aegir-dorm',
    displayName: '埃吉尔·宿舍',
    species: '埃吉尔',
    profession: 'RANGER',
    professionLabel: '采集者',
    background: '宿舍造型的埃吉尔，喜欢布置休息的地方，也会在旅途中收集材料。',
    personality: {
      summary: '休息时更随和，喜欢在安静的环境里聊天。',
      traits: ['随和', '爽快', '善于观察'],
      likes: ['喝茶', '整理旅行纪念品', '午睡'],
      speechStyle: '表达轻松自然，愿意谈论当天的小见闻。',
    },
    voiceStyleId: 'voice.aegir-dorm',
    adventureFocus: ['高速行动', '采集材料', '发现隐藏路线'],
    basePower: 25,
    baseStats: { hp: 84, atk: 18, def: 14, spd: 22, luk: 20 },
    growthPerLevel: { hp: 9, atk: 3, def: 2, spd: 4, luk: 3 },
    unlock: { kind: 'STARTER' },
  }),
]);

const rosterById = new Map<string, (typeof modelRoster)[number]>(modelRoster.map(entry => [entry.characterId, entry]));
const secondStarterId = rosterById.has('anchorage') ? 'anchorage' : modelRoster.find(entry => entry.characterId !== 'aegir')?.characterId;
export function canonicalCharacterId(characterId: string): string {
  return characterId === 'aegir-island' || characterId === 'aegir-dorm' ? 'aegir' : characterId;
}

export function getCharacterOutfits(characterId: string) {
  return rosterById.get(canonicalCharacterId(characterId))?.outfits ?? [];
}

export function getPetOutfitId(characterId: string, requested?: string): string | undefined {
  const model = rosterById.get(canonicalCharacterId(characterId));
  if (!model) return undefined;
  if (requested && model.outfits.some(outfit => outfit.outfitId === requested)) return requested;
  const preferred = characterId === 'aegir-dorm' ? 'dorm-noshoes' : characterId === 'aegir-island' ? 'island-00' : null;
  if (preferred && model.outfits.some(outfit => outfit.outfitId === preferred)) return preferred;
  return model.defaultOutfitId;
}

export const CHARACTER_CATALOG: readonly CharacterDefinition[] = Object.freeze(modelRoster.map(model => {
  const mage = legacyAegirDefinitions[0]!;
  const ranger = legacyAegirDefinitions[1]!;
  if (model.characterId === 'aegir') return immutableCharacter({
    ...mage, characterId: model.characterId, displayName: model.displayName, voiceStyleId: 'voice.aegir',
    background: '喜欢探索并记录旅途见闻的埃吉尔，可以切换岛屿和宿舍等外观。', unlock: { kind: 'STARTER' },
  });
  return immutableCharacter({
    ...ranger, characterId: model.characterId, displayName: model.displayName, species: '伙伴',
    background: model.displayName + '可以更换角色外观，并陪伴你探索。',
    personality: {
      summary: '旅途中的伙伴。',
      traits: [], likes: [], speechStyle: '用自然、友好的语气交流。',
    },
    voiceStyleId: 'voice.' + model.characterId,
    adventureFocus: ['采集', '探索路线'],
    unlock: { kind: model.characterId === secondStarterId ? 'STARTER' : 'FREE' },
  });
}));

export const STARTER_CHARACTER_IDS: readonly string[] = Object.freeze(
  CHARACTER_CATALOG.filter(definition => definition.unlock.kind === 'STARTER').map(definition => definition.characterId),
);

export function findCharacterDefinition(characterId: string): CharacterDefinition | undefined {
  return CHARACTER_CATALOG.find(definition => definition.characterId === characterId)
    ?? legacyAegirDefinitions.find(definition => definition.characterId === characterId);
}

const formerSupportProfile = Object.freeze({
  profession: 'MECHANICAL_SUPPORT' as const,
  basePower: 28,
  baseStats: Object.freeze({ hp: 100, atk: 15, def: 24, spd: 11, luk: 14 }),
  growthPerLevel: Object.freeze({ hp: 12, atk: 2, def: 4, spd: 1, luk: 2 }),
});

/** Existing pets retain their original combat role when their appearance is migrated. */
export function findCharacterBattleProfile(characterId: string, legacyCharacterId?: string):
  (CharacterProgressionProfile & { readonly profession: CharacterProfession }) | undefined {
  return legacyCharacterId === 'nova' ? formerSupportProfile : findCharacterDefinition(characterId);
}

export interface CharacterAcquisitionContext {
  /** All existing pet instances, not unique templates. Old/unknown stable IDs
   * still consume a capacity slot. Future rules may allow repeated IDs. */
  readonly ownedCharacterIds: readonly string[];
  readonly settledTrips: number;
  readonly walletCoins: number;
}

export type CharacterAcquisitionDecision =
  | { readonly ok: true; readonly definition: CharacterDefinition; readonly coinCost: number }
  | { readonly ok: false; readonly reason: 'UNKNOWN_CHARACTER' }
  | { readonly ok: false; readonly reason: 'ALREADY_OWNED'; readonly ownedInstances: number; readonly maxInstances: number }
  | { readonly ok: false; readonly reason: 'CAPACITY_REACHED'; readonly ownedPets: number; readonly maxPets: number }
  | { readonly ok: false; readonly reason: 'UNMET_REQUIREMENT'; readonly settledTrips: number; readonly requiredSettledTrips: number }
  | { readonly ok: false; readonly reason: 'INSUFFICIENT_COINS'; readonly walletCoins: number; readonly coinCost: number };

const stableId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

function requireAcquisitionContext(context: CharacterAcquisitionContext): void {
  if (context === null || typeof context !== 'object' || !Array.isArray(context.ownedCharacterIds)
    || !Number.isSafeInteger(context.settledTrips) || context.settledTrips < 0
    || !Number.isSafeInteger(context.walletCoins) || context.walletCoins < 0) {
    throw new RangeError('Invalid authoritative character acquisition context');
  }
  for (const id of context.ownedCharacterIds) {
    if (typeof id !== 'string' || !stableId.test(id)) throw new RangeError('Invalid authoritative character acquisition context');
  }
}

/** Pure eligibility check over the authoritative context. Failure precedence
 * intentionally remains stable: unknown, duplicate template, total capacity,
 * exploration requirement, then insufficient shared in-game coins.
 * This never reserves currency or creates a pet; app-service must recompute
 * eligibility within the transaction that debits the wallet and creates one.
 */
export function evaluateCharacterAcquisition(characterId: string, context: CharacterAcquisitionContext): CharacterAcquisitionDecision {
  requireAcquisitionContext(context);
  const definition = CHARACTER_CATALOG.find(entry => entry.characterId === characterId);
  if (definition === undefined) return { ok: false, reason: 'UNKNOWN_CHARACTER' };
  const ownedInstances = context.ownedCharacterIds.filter(id => canonicalCharacterId(id) === definition.characterId).length;
  if (ownedInstances >= MAX_INSTANCES_PER_CHARACTER) {
    return { ok: false, reason: 'ALREADY_OWNED', ownedInstances, maxInstances: MAX_INSTANCES_PER_CHARACTER };
  }
  if (context.ownedCharacterIds.length >= MAX_OWNED_PETS) {
    return { ok: false, reason: 'CAPACITY_REACHED', ownedPets: context.ownedCharacterIds.length, maxPets: MAX_OWNED_PETS };
  }
  const requirement = definition.unlock;
  if (requirement.kind !== 'EXPLORATION_COINS') return { ok: true, definition, coinCost: 0 };
  if (context.settledTrips < requirement.requiredSettledTrips) {
    return { ok: false, reason: 'UNMET_REQUIREMENT', settledTrips: context.settledTrips, requiredSettledTrips: requirement.requiredSettledTrips };
  }
  if (context.walletCoins < requirement.coinCost) {
    return { ok: false, reason: 'INSUFFICIENT_COINS', walletCoins: context.walletCoins, coinCost: requirement.coinCost };
  }
  return { ok: true, definition, coinCost: requirement.coinCost };
}

/** Canonical user-visible nickname, independent of stable IDs. NFC accepts
 * ordinary Chinese and other Unicode scripts without changing their meaning;
 * control/format/surrogate characters and line breaks are refused. Rejecting
 * format characters also prevents invisible-only and bidirectional override
 * names; composed emoji without format joiners are accepted.
 */
export function normalizeCharacterNickname(value: unknown): string {
  if (typeof value !== 'string' || value.length > 1024 || /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)) {
    throw new RangeError('Invalid character nickname');
  }
  const nickname = value.normalize('NFC').trim();
  if (nickname.length < 1 || nickname.length > MAX_CHARACTER_NICKNAME_LENGTH) {
    throw new RangeError('Character nickname must contain 1–80 UTF-16 units');
  }
  return nickname;
}

export function isValidCharacterNickname(value: unknown): boolean {
  try { normalizeCharacterNickname(value); return true; }
  catch { return false; }
}
