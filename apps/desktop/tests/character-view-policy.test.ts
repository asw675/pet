import { describe, expect, it } from 'vitest';
import { effectScope, nextTick, shallowRef } from 'vue';
import { characterCatalogPageSchema } from '@pet-desktop/contracts';
import type { AppSnapshot, CharacterCatalogPage, CharacterCatalogRow, PetSnapshot } from '@pet-desktop/contracts';
import { CHARACTER_CATALOG, CHARACTER_CATALOG_VERSION } from '@pet-desktop/domain/character-catalog';
import { canOfferAcquisition, catalogMatchesSnapshot, confirmCharacterQuote, createCharacterQuote, prepareNicknameChange, usableCharacterCatalog } from '../src/renderer/shared/character-view-policy';
import type { NicknameDraft, StampedCharacterCatalog } from '../src/renderer/shared/character-view-policy';
import { usePetLibrary } from '../src/renderer/control-center/usePetLibrary';

const pet = (petId: string, characterId: string, nickname: string): PetSnapshot => ({
  petId, characterId, nickname, presence: 'HOME', activity: 'IDLE', mood: 'CALM', healthStatus: 'NORMAL',
  visibility: 'HIDDEN', moodScore: 80, healthPoints: 90, energy: 100, bond: 20, level: 1, xp: 0, revision: 2,
});
const first = { ...pet('pet-1', 'aegir', '埃吉尔'), outfitId: 'island-00' };
const second = pet('pet-2', 'anchorage', '安克雷奇');
const snapshot: AppSnapshot = { revision: 10, primaryPetId: first.petId, doNotDisturb: false, pausedRender: false,
  walletCoins: 18, pets: [first, second] };
const catalog: CharacterCatalogPage = characterCatalogPageSchema.parse({
  revision: snapshot.revision, catalogVersion: CHARACTER_CATALOG_VERSION, settledTrips: 3, walletCoins: snapshot.walletCoins,
  rows: CHARACTER_CATALOG.map(definition => {
    const instances = snapshot.pets.filter(pet => pet.characterId === definition.characterId)
      .map(pet => ({ petId: pet.petId, nickname: pet.nickname, origin: 'STARTER', acquiredAt: 1 }));
    return { ...definition, availability: instances.length ? 'ALREADY_OWNED' : 'AVAILABLE', instances };
  }),
});
const stamp: StampedCharacterCatalog = { generation: 4, catalog };
const missingStarterSnapshot: AppSnapshot = { ...snapshot, pets: [first] };
const withStarter = (changes: Partial<CharacterCatalogRow>, page: CharacterCatalogPage = catalog): CharacterCatalogPage => ({
  ...page, rows: page.rows.map(row => row.characterId === second.characterId ? { ...row, ...changes } : row),
});
const missingStarterCatalog = characterCatalogPageSchema.parse(withStarter({ availability: 'AVAILABLE', instances: [] }));
const missingStarterStamp = { ...stamp, catalog: missingStarterCatalog };
const starter = missingStarterCatalog.rows.find(row => row.characterId === second.characterId)!;

describe('pet library navigation', () => {
  it('browses individual profiles without changing the primary pet and handles their removal', async () => {
    const scope = effectScope();
    const live = shallowRef<AppSnapshot | null>(snapshot);
    try {
      const view = scope.run(() => usePetLibrary(live, shallowRef(catalog)))!;
      expect(view.pet.value?.petId).toBe(first.petId);
      view.section.value = 'catalog';
      view.openProfile('missing');
      expect(view.section.value).toBe('catalog');
      view.openProfile(second.petId);
      expect(view.section.value).toBe('owned');
      expect(view.pet.value?.petId).toBe(second.petId);
      expect(live.value?.primaryPetId).toBe(first.petId);
      live.value = { ...snapshot, pets: [first] };
      await nextTick();
      expect(view.pet.value?.petId).toBe(first.petId);
    } finally { scope.stop(); }
  });

  it('restores the catalog page after visiting a profile or waiting for a matching snapshot', async () => {
    const scope = effectScope();
    const current = shallowRef<CharacterCatalogPage | null>(catalog);
    try {
      const view = scope.run(() => usePetLibrary(shallowRef(snapshot), current))!;
      view.section.value = 'catalog';
      expect(view.pageCount.value).toBeGreaterThan(1);
      view.catalogIndex.value = 1;
      const firstOnPage = view.visibleTemplates.value[0]!.characterId;
      view.openProfile(first.petId);
      current.value = null;
      await nextTick();
      expect(view.catalogIndex.value).toBe(1);
      current.value = catalog;
      view.section.value = 'catalog';
      await nextTick();
      expect(view.visibleTemplates.value[0]?.characterId).toBe(firstOnPage);
      current.value = { ...catalog, rows: catalog.rows.slice(0, 1) };
      await nextTick();
      expect(view.catalogIndex.value).toBe(0);
      current.value = catalog;
      view.catalogSearch.value = 'aegir';
      await nextTick();
      view.openProfile(first.petId);
      view.section.value = 'catalog';
      expect(view.visibleTemplates.value.map(row => row.characterId)).toEqual(['aegir']);
    } finally { scope.stop(); }
  });
});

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

  it('keeps acquired character ownership stable when changing outfits or loading an archived duplicate', () => {
    const archived = { ...pet('merged-aegir', first.characterId, '旧版埃吉尔'), outfitId: 'dorm-noshoes', mergedIntoPetId: first.petId };
    const changed = { ...snapshot, pets: [{ ...first, outfitId: 'dorm-bunny' }, second], archivedPets: [archived] };
    expect(usableCharacterCatalog(stamp, 4, changed)).toBe(catalog);
    expect(createCharacterQuote(stamp, 4, changed, first.characterId, true)).toBeUndefined();
    expect(prepareNicknameChange({ generation: 4, petId: archived.petId, originalNickname: archived.nickname, input: '新昵称' },
      4, changed, true)).toEqual({ ok: false, reason: 'STALE' });
  });

  it('respects backend availability and refuses contradictory projected requirements or ownership', () => {
    expect(canOfferAcquisition(starter, missingStarterCatalog)).toBe(true);
    for (const availability of ['ALREADY_OWNED', 'CAPACITY_REACHED', 'UNMET_REQUIREMENT', 'INSUFFICIENT_COINS'] as const) {
      expect(canOfferAcquisition({ ...starter, availability }, missingStarterCatalog)).toBe(false);
    }
    const paid = { ...starter, unlock: { kind: 'EXPLORATION_COINS', coinCost: 16, requiredSettledTrips: 3 } } as const;
    expect(canOfferAcquisition(paid, { ...missingStarterCatalog, walletCoins: 15 })).toBe(false);
    expect(canOfferAcquisition(paid, { ...missingStarterCatalog, settledTrips: 2 })).toBe(false);
    expect(canOfferAcquisition({ ...starter, instances: [{ petId: 'owned-pet', nickname: '旅伴', origin: 'GAME', acquiredAt: 5 }] }, missingStarterCatalog)).toBe(false);
    expect(createCharacterQuote(stamp, 4, snapshot, first.characterId, true)).toBeUndefined();
    expect(createCharacterQuote(stamp, 4, snapshot, 'invented', true)).toBeUndefined();
    expect(createCharacterQuote(missingStarterStamp, 4, missingStarterSnapshot, second.characterId, false)).toBeUndefined();
  });

  it('quotes the missing starter at no cost and creates only a closed service command payload', () => {
    const quote = createCharacterQuote(missingStarterStamp, 4, missingStarterSnapshot, second.characterId, true);
    expect(quote).toMatchObject({ generation: 4, revision: 10, catalogVersion: CHARACTER_CATALOG_VERSION,
      characterId: second.characterId, displayName: starter.displayName, coinCost: 0, walletCoins: 18, settledTrips: 3, requiredSettledTrips: 0, unlockKind: 'STARTER' });
    expect(confirmCharacterQuote(quote!, missingStarterStamp, 4, missingStarterSnapshot, true)).toEqual({
      characterId: second.characterId, catalogVersion: CHARACTER_CATALOG_VERSION,
    });
    expect(snapshot.walletCoins).toBe(18); // no optimistic debit
    expect(snapshot.pets).toEqual([first, second]); // no fabricated instance
  });

  it('can acquire a free imported character without coins or travel progress', () => {
    const emptyWallet = { ...snapshot, walletCoins: 0 };
    const freeStamp = { ...stamp, catalog: { ...catalog, walletCoins: 0, settledTrips: 0 } };
    const quote = createCharacterQuote(freeStamp, 4, emptyWallet, 'sirius', true);
    expect(quote).toMatchObject({ unlockKind: 'FREE', coinCost: 0, requiredSettledTrips: 0 });
    expect(confirmCharacterQuote(quote!, freeStamp, 4, emptyWallet, true))
      .toEqual({ characterId: 'sirius', catalogVersion: CHARACTER_CATALOG_VERSION });
  });

  it('invalidates a previously confirmed price if generation, authority, version, cost, eligibility or data changed', () => {
    const quote = createCharacterQuote(missingStarterStamp, 4, missingStarterSnapshot, second.characterId, true)!;
    expect(confirmCharacterQuote(quote, missingStarterStamp, 5, missingStarterSnapshot, true)).toBeUndefined();
    expect(confirmCharacterQuote(quote, missingStarterStamp, 4, missingStarterSnapshot, false)).toBeUndefined();
    const updatedVersion = { ...missingStarterCatalog, catalogVersion: CHARACTER_CATALOG_VERSION + 1 };
    expect(confirmCharacterQuote(quote, { ...missingStarterStamp, catalog: updatedVersion }, 4, missingStarterSnapshot, true)).toBeUndefined();
    const paid = withStarter({ unlock: { kind: 'EXPLORATION_COINS', requiredSettledTrips: 3, coinCost: 17 } }, missingStarterCatalog);
    expect(confirmCharacterQuote(quote, { ...missingStarterStamp, catalog: paid }, 4, missingStarterSnapshot, true)).toBeUndefined();
    const capped = withStarter({ availability: 'CAPACITY_REACHED' }, missingStarterCatalog);
    expect(confirmCharacterQuote(quote, { ...missingStarterStamp, catalog: capped }, 4, missingStarterSnapshot, true)).toBeUndefined();
    expect(confirmCharacterQuote(quote, { ...missingStarterStamp, catalog: { ...missingStarterCatalog, settledTrips: 4 } }, 4, missingStarterSnapshot, true)).toBeUndefined();
    const refreshed = { ...missingStarterSnapshot, revision: 11, walletCoins: 19 };
    expect(confirmCharacterQuote(quote, { ...missingStarterStamp, catalog: { ...missingStarterCatalog, revision: 11, walletCoins: 19 } },
      4, refreshed, true)).toBeUndefined();
  });
});

describe('Per-instance nickname draft confirmation', () => {
  const draft: NicknameDraft = { generation: 4, petId: first.petId, originalNickname: first.nickname, input: '  星辰  ' };
  it('normalizes the draft and targets exactly one stable pet ID without changing displayed data', () => {
    expect(prepareNicknameChange(draft, 4, snapshot, true)).toEqual({ ok: true, payload: { petId: first.petId, nickname: '星辰' } });
    expect(snapshot.pets[0]?.nickname).toBe(first.nickname);
    expect(snapshot.pets[1]?.nickname).toBe(second.nickname);
    expect(prepareNicknameChange({ ...draft, input: ' e\u0301 ' }, 4, snapshot, true)).toEqual({ ok: true, payload: { petId: first.petId, nickname: 'é' } });
  });

  it('rejects whitespace, invalid format/control characters, overlength and unchanged names', () => {
    for (const input of ['  ', '星\n辰', '星\u202e辰', '字'.repeat(81)]) {
      expect(prepareNicknameChange({ ...draft, input }, 4, snapshot, true)).toEqual({ ok: false, reason: 'INVALID' });
    }
    expect(prepareNicknameChange({ ...draft, input: ` ${first.nickname} ` }, 4, snapshot, true)).toEqual({ ok: false, reason: 'UNCHANGED' });
  });

  it('does not submit edited nicknames if the original instance changed, disappeared or service restarted', () => {
    expect(prepareNicknameChange(draft, 5, snapshot, true)).toEqual({ ok: false, reason: 'STALE' });
    expect(prepareNicknameChange(draft, 4, { ...snapshot, pets: [second] }, true)).toEqual({ ok: false, reason: 'STALE' });
    expect(prepareNicknameChange(draft, 4, { ...snapshot, pets: [{ ...first, nickname: '已重命名' }, second] }, true)).toEqual({ ok: false, reason: 'STALE' });
    expect(prepareNicknameChange(draft, 4, snapshot, false)).toEqual({ ok: false, reason: 'UNAVAILABLE' });
  });
});
