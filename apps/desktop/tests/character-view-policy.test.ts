import { describe, expect, it } from 'vitest';
import { characterCatalogPageSchema } from '@pet-desktop/contracts';
import type { AppSnapshot, CharacterCatalogPage, CharacterCatalogRow, PetSnapshot } from '@pet-desktop/contracts';
import { CHARACTER_CATALOG, CHARACTER_CATALOG_VERSION } from '@pet-desktop/domain/character-catalog';
import { canOfferAcquisition, catalogMatchesSnapshot, confirmCharacterQuote, createCharacterQuote, prepareNicknameChange, usableCharacterCatalog } from '../src/renderer/shared/character-view-policy';
import type { NicknameDraft, StampedCharacterCatalog } from '../src/renderer/shared/character-view-policy';

const pet = (petId: string, characterId: string, nickname: string): PetSnapshot => ({
  petId, characterId, nickname, presence: 'HOME', activity: 'IDLE', mood: 'CALM', healthStatus: 'NORMAL',
  visibility: 'HIDDEN', moodScore: 80, healthPoints: 90, energy: 100, bond: 20, level: 1, xp: 0, revision: 2,
});
const first = pet('pet-1', 'aegir-island', '埃吉尔·岛屿');
const second = pet('pet-2', 'aegir-dorm', '埃吉尔·宿舍');
const snapshot: AppSnapshot = { revision: 10, primaryPetId: first.petId, doNotDisturb: false, pausedRender: false,
  walletCoins: 18, pets: [first, second] };
const catalog: CharacterCatalogPage = characterCatalogPageSchema.parse({
  revision: snapshot.revision, catalogVersion: CHARACTER_CATALOG_VERSION, settledTrips: 3, walletCoins: snapshot.walletCoins,
  rows: CHARACTER_CATALOG.map(definition => ({ ...definition, availability: 'ALREADY_OWNED',
    instances: snapshot.pets.filter(pet => pet.characterId === definition.characterId).map(pet => ({ petId: pet.petId, nickname: pet.nickname, origin: 'STARTER', acquiredAt: 1 })) })),
});
const stamp: StampedCharacterCatalog = { generation: 4, catalog };
const missingDormSnapshot: AppSnapshot = { ...snapshot, pets: [first] };
const withDorm = (changes: Partial<CharacterCatalogRow>, page: CharacterCatalogPage = catalog): CharacterCatalogPage => ({
  ...page, rows: page.rows.map(row => row.characterId === 'aegir-dorm' ? { ...row, ...changes } : row),
});
const missingDormCatalog = characterCatalogPageSchema.parse(withDorm({ availability: 'AVAILABLE', instances: [] }));
const missingDormStamp = { ...stamp, catalog: missingDormCatalog };
const dorm = missingDormCatalog.rows.find(row => row.characterId === 'aegir-dorm')!;

describe('Character catalog authority and explicit acquisition quotes', () => {
  it('uses the real catalog projection only when revision, wallet and actual owned instance IDs/nicknames agree', () => {
    expect(catalogMatchesSnapshot(catalog, snapshot)).toBe(true);
    expect(usableCharacterCatalog(stamp, 4, snapshot)).toBe(catalog);
    expect(usableCharacterCatalog(stamp, 3, snapshot)).toBeNull();
    expect(usableCharacterCatalog(stamp, null, snapshot)).toBeNull();
    expect(usableCharacterCatalog(stamp, 4, null)).toBeNull();
    expect(usableCharacterCatalog(stamp, 4, { ...snapshot, revision: 11 })).toBeNull();
    expect(usableCharacterCatalog(stamp, 4, { ...snapshot, walletCoins: 17 })).toBeNull();
    expect(usableCharacterCatalog(stamp, 4, { ...snapshot, pets: [first, { ...second, nickname: '改过的昵称' }] })).toBeNull();
    expect(usableCharacterCatalog(stamp, 4, { ...snapshot, pets: [first, { ...second, petId: 'other' }] })).toBeNull();
    // Historical unknown template remains an independent owned pet card.
    expect(usableCharacterCatalog(stamp, 4, { ...snapshot, pets: [...snapshot.pets, pet('legacy', 'retired-template', '旧伙伴')] })).toBe(catalog);
  });

  it('respects backend availability and refuses contradictory projected requirements or ownership', () => {
    expect(canOfferAcquisition(dorm, missingDormCatalog)).toBe(true);
    for (const availability of ['ALREADY_OWNED', 'CAPACITY_REACHED', 'UNMET_REQUIREMENT', 'INSUFFICIENT_COINS'] as const) {
      expect(canOfferAcquisition({ ...dorm, availability }, missingDormCatalog)).toBe(false);
    }
    const paid = { ...dorm, unlock: { kind: 'EXPLORATION_COINS', coinCost: 16, requiredSettledTrips: 3 } } as const;
    expect(canOfferAcquisition(paid, { ...missingDormCatalog, walletCoins: 15 })).toBe(false);
    expect(canOfferAcquisition(paid, { ...missingDormCatalog, settledTrips: 2 })).toBe(false);
    expect(canOfferAcquisition({ ...dorm, instances: [{ petId: 'pet-dorm', nickname: '旅伴', origin: 'GAME', acquiredAt: 5 }] }, missingDormCatalog)).toBe(false);
    expect(createCharacterQuote(stamp, 4, snapshot, 'aegir-island', true)).toBeUndefined();
    expect(createCharacterQuote(stamp, 4, snapshot, 'invented', true)).toBeUndefined();
    expect(createCharacterQuote(missingDormStamp, 4, missingDormSnapshot, 'aegir-dorm', false)).toBeUndefined();
  });

  it('quotes the missing starter at no cost and creates only a closed service command payload', () => {
    const quote = createCharacterQuote(missingDormStamp, 4, missingDormSnapshot, 'aegir-dorm', true);
    expect(quote).toMatchObject({ generation: 4, revision: 10, catalogVersion: CHARACTER_CATALOG_VERSION,
      characterId: 'aegir-dorm', displayName: dorm.displayName, coinCost: 0, walletCoins: 18, settledTrips: 3, requiredSettledTrips: 0, unlockKind: 'STARTER' });
    expect(confirmCharacterQuote(quote!, missingDormStamp, 4, missingDormSnapshot, true)).toEqual({
      characterId: 'aegir-dorm', catalogVersion: CHARACTER_CATALOG_VERSION,
    });
    expect(snapshot.walletCoins).toBe(18); // no optimistic debit
    expect(snapshot.pets).toEqual([first, second]); // no fabricated instance
  });

  it('invalidates a previously confirmed price if generation, authority, version, cost, eligibility or data changed', () => {
    const quote = createCharacterQuote(missingDormStamp, 4, missingDormSnapshot, 'aegir-dorm', true)!;
    expect(confirmCharacterQuote(quote, missingDormStamp, 5, missingDormSnapshot, true)).toBeUndefined();
    expect(confirmCharacterQuote(quote, missingDormStamp, 4, missingDormSnapshot, false)).toBeUndefined();
    expect(confirmCharacterQuote(quote, { ...missingDormStamp, catalog: { ...missingDormCatalog, catalogVersion: 3 } }, 4, missingDormSnapshot, true)).toBeUndefined();
    const paid = withDorm({ unlock: { kind: 'EXPLORATION_COINS', requiredSettledTrips: 3, coinCost: 17 } }, missingDormCatalog);
    expect(confirmCharacterQuote(quote, { ...missingDormStamp, catalog: paid }, 4, missingDormSnapshot, true)).toBeUndefined();
    const capped = withDorm({ availability: 'CAPACITY_REACHED' }, missingDormCatalog);
    expect(confirmCharacterQuote(quote, { ...missingDormStamp, catalog: capped }, 4, missingDormSnapshot, true)).toBeUndefined();
    expect(confirmCharacterQuote(quote, { ...missingDormStamp, catalog: { ...missingDormCatalog, settledTrips: 4 } }, 4, missingDormSnapshot, true)).toBeUndefined();
    const refreshed = { ...missingDormSnapshot, revision: 11, walletCoins: 19 };
    expect(confirmCharacterQuote(quote, { ...missingDormStamp, catalog: { ...missingDormCatalog, revision: 11, walletCoins: 19 } },
      4, refreshed, true)).toBeUndefined();
  });
});

describe('Per-instance nickname draft confirmation', () => {
  const draft: NicknameDraft = { generation: 4, petId: first.petId, originalNickname: first.nickname, input: '  星辰  ' };
  it('normalizes the draft and targets exactly one stable pet ID without changing displayed data', () => {
    expect(prepareNicknameChange(draft, 4, snapshot, true)).toEqual({ ok: true, payload: { petId: first.petId, nickname: '星辰' } });
    expect(snapshot.pets[0]?.nickname).toBe('埃吉尔·岛屿');
    expect(snapshot.pets[1]?.nickname).toBe('埃吉尔·宿舍');
    expect(prepareNicknameChange({ ...draft, input: ' e\u0301 ' }, 4, snapshot, true)).toEqual({ ok: true, payload: { petId: first.petId, nickname: 'é' } });
  });

  it('rejects whitespace, invalid format/control characters, overlength and unchanged names', () => {
    for (const input of ['  ', '星\n辰', '星\u202e辰', '字'.repeat(81)]) {
      expect(prepareNicknameChange({ ...draft, input }, 4, snapshot, true)).toEqual({ ok: false, reason: 'INVALID' });
    }
    expect(prepareNicknameChange({ ...draft, input: ' 埃吉尔·岛屿 ' }, 4, snapshot, true)).toEqual({ ok: false, reason: 'UNCHANGED' });
  });

  it('does not submit edited nicknames if the original instance changed, disappeared or service restarted', () => {
    expect(prepareNicknameChange(draft, 5, snapshot, true)).toEqual({ ok: false, reason: 'STALE' });
    expect(prepareNicknameChange(draft, 4, { ...snapshot, pets: [second] }, true)).toEqual({ ok: false, reason: 'STALE' });
    expect(prepareNicknameChange(draft, 4, { ...snapshot, pets: [{ ...first, nickname: '已重命名' }, second] }, true)).toEqual({ ok: false, reason: 'STALE' });
    expect(prepareNicknameChange(draft, 4, snapshot, false)).toEqual({ ok: false, reason: 'UNAVAILABLE' });
  });
});
