<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import type { ModelLibraryDeleteResult, ModelOutfitRequest } from '../../../shared/model-outfit-ipc';
import { libraryCharacters, libraryKey } from '../../../shared/model-library-selection';
import { acceptModelLibraryState, modelOutfit, modelOutfits } from '../../asset-packs/model-outfit-portraits';
import PetPortrait from '../../shared/PetPortrait.vue';
import { useAppStore } from '../../shared/store';

const search = defineModel<string>({ required: true });
const store = useAppStore();
const bridge = window.petDesktop?.role === 'control-center' ? window.petDesktop : undefined;
const pageSize = 16;
const page = ref(0);
const searchInput = ref<HTMLInputElement | null>(null);
const busy = ref<string>();
const feedback = ref<{ text: string; error: boolean }>();

const active = computed(() => new Set((store.snapshot?.pets ?? []).flatMap(pet => {
  const outfit = modelOutfit(pet.characterId, pet.outfitId);
  return outfit ? [libraryKey(pet.characterId, outfit.outfitId)] : [];
})));
const rows = computed(() => [...libraryCharacters.values()].flatMap(character =>
  modelOutfits(character.characterId).map(outfit => ({
    ...outfit, characterId: character.characterId, displayName: character.displayName,
    key: libraryKey(character.characterId, outfit.outfitId),
  }))));
const filtered = computed(() => {
  const query = search.value.normalize('NFKC').trim().toLocaleLowerCase();
  return rows.value.filter(row => [row.displayName, row.label, row.characterId]
    .some(value => value.normalize('NFKC').toLocaleLowerCase().includes(query)));
});
const pages = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize)));
const visible = computed(() => filtered.value.slice(page.value * pageSize, (page.value + 1) * pageSize));
watch(search, () => { page.value = 0; });
watch(pages, count => { page.value = Math.min(page.value, count - 1); });

const errors: Record<Extract<ModelLibraryDeleteResult, { ok: false }>['code'], string> = {
  INVALID_REQUEST: '无法识别这套模型。',
  FORBIDDEN: '请在已安装的应用中删除模型。',
  NOT_FOUND: '没有找到这套模型。',
  CANCELLED: '已取消删除。',
  BUSY: '正在执行另一项操作，请稍后再试。',
  STORAGE_ERROR: '未能移到回收站。请检查安装目录的写入权限和磁盘回收站设置。',
};

async function remove(row: ModelOutfitRequest & { key: string; label: string }): Promise<void> {
  if (!bridge || busy.value || !store.ready) return;
  busy.value = row.key;
  feedback.value = undefined;
  try {
    const result = await bridge.deleteModelOutfit({ characterId: row.characterId, outfitId: row.outfitId });
    if (result.ok) {
      acceptModelLibraryState(result.state);
      feedback.value = { text: '「' + row.label + '」已移到回收站。', error: false };
      await nextTick();
      searchInput.value?.focus({ preventScroll: true });
    } else {
      feedback.value = { text: errors[result.code], error: result.code !== 'CANCELLED' };
    }
  } finally { busy.value = undefined; }
}
</script>

<template>
  <section class="panel resource-panel" aria-labelledby="local-models">
    <header>
      <h2 id="local-models">本地模型</h2>
      <span class="small muted">{{ rows.length }} 套</span>
    </header>
    <label class="resource-search">搜索模型
      <input ref="searchInput" v-model="search" type="search" placeholder="角色名或服装名" />
    </label>
    <p v-if="feedback" class="small" :class="{ 'resource-error': feedback.error }" role="status">{{ feedback.text }}</p>
    <p v-if="!visible.length" class="small muted">{{ rows.length ? '没有匹配的模型。' : '当前没有可用的本地模型。' }}</p>
    <ul v-else class="resources">
      <li v-for="row in visible" :key="row.key">
        <div class="resource-portrait"><PetPortrait :character-id="row.characterId" :outfit-id="row.outfitId" paused /></div>
        <div class="resource-name">
          <strong>{{ row.displayName }}</strong>
          <span class="small muted">{{ row.label }} · {{ (row.bytes / 1024 / 1024).toFixed(1) }} MiB</span>
          <small v-if="active.has(row.key)">已穿戴</small>
        </div>
        <button type="button" class="button button-secondary remove-model" :disabled="!bridge || !store.ready || !!busy"
          :aria-label="'删除模型 ' + row.displayName + ' ' + row.label" @click="remove(row)">
          {{ busy === row.key ? '处理中…' : '删除模型' }}
        </button>
      </li>
    </ul>
    <nav v-if="pages > 1" class="resource-pages" aria-label="模型资源分页">
      <button type="button" class="button button-secondary" :disabled="page === 0" @click="page--">上一页</button>
      <span class="small muted">第 {{ page + 1 }} / {{ pages }} 页</span>
      <button type="button" class="button button-secondary" :disabled="page + 1 >= pages" @click="page++">下一页</button>
    </nav>
  </section>
</template>

<style scoped>
.resource-panel { display: grid; gap: 12px; padding: 16px; }
.resource-panel header, .resource-pages { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.resource-panel h2, .resource-panel p { margin: 0; }
.resource-search { display: grid; gap: 5px; max-width: 400px; font-size: 13px; }
.resources { display: grid; gap: 6px; margin: 0; padding: 0; list-style: none; }
.resources li { display: grid; grid-template-columns: 42px minmax(0, 1fr) auto; align-items: center; gap: 8px; min-height: 58px; padding: 5px 6px; border-bottom: 1px solid var(--border-subtle); }
.resource-portrait { height: 48px; }
.resource-name { display: grid; gap: 2px; overflow-wrap: anywhere; }
.resource-name small { color: var(--gold); }
.resource-error, .remove-model:not(:disabled) { color: #f5b7ac; }
</style>
