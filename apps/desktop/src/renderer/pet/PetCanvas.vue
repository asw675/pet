<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { Activity } from '@pet-desktop/contracts';
import { loadBuiltinPack } from '../asset-packs/builtin-registry';
import { loadInstalledPack } from '../asset-packs/installed-pack';
import { loadModelOutfitPack } from '../asset-packs/model-outfit-pack';
import { modelCharacter, modelOutfit } from '../asset-packs/model-outfit-portraits';
import { AdaptiveRendererHost } from '../rendering/adaptive-renderer-host';
import type { AdaptiveRenderState, SourceMotionOption } from '../rendering/adaptive-renderer-host';
import { CanvasRenderer } from '../rendering/canvas-renderer';
import { semanticIdForActivity } from '../rendering/action-controller';
import type { HitRegion, MouthSample, RenderProfile } from '../rendering/contract';
import type { ModelPart } from '../rendering/gltf-model-parts';
import PetPortrait from '../shared/PetPortrait.vue';
import { hasOutfitModelFrame, outfitFeedbackFor, type OutfitLoadReason } from './outfit-feedback';

const props = defineProps<{
  characterId: string;
  outfitId?: string | undefined;
  activity: Activity | null;
  paused: boolean;
  reducedMotion: boolean;
  interactive: boolean;
  dragging?: boolean;
  automaticMotion: boolean;
}>();
const emit = defineEmits<{
  touch: [region: string];
  visual: [report: { characterId: string; result: 'READY' | 'FALLBACK' }];
}>();
const surface = ref<HTMLDivElement | null>(null);
const hasFrame = ref(false);
const loadState = ref<'loading' | 'ready' | 'failed'>('loading');
const modelRemoved = computed(() => !!modelCharacter(props.characterId) && !modelOutfit(props.characterId, props.outfitId));
const loadedOutfitId = ref<string>();
const outfitFeedback = ref<ReturnType<typeof outfitFeedbackFor>>(null);
let outfitLoad: { characterId: string; outfitId: string; label: string; reason: OutfitLoadReason } | undefined;
let outfitNoticeTimer: number | undefined;
const sourceMotions = ref<readonly SourceMotionOption[]>([]);
const selectedSourceMotion = ref<string>();
const sourceMotionEnabled = ref(false);
const modelParts = ref<readonly ModelPart[]>([]);
const hiddenParts = ref<readonly string[]>([]);

function partStorageKey(): string {
  return 'pet-model-parts:' + props.characterId + '/' + (modelOutfit(props.characterId, props.outfitId)?.outfitId ?? 'default');
}

function restoreParts(): void {
  let requested: unknown;
  try { requested = JSON.parse(window.localStorage.getItem(partStorageKey()) ?? '[]'); }
  catch { requested = []; }
  hiddenParts.value = renderer?.setHiddenParts(Array.isArray(requested)
    ? requested.filter((id): id is string => typeof id === 'string') : []) ?? [];
}

function setHiddenParts(ids: readonly string[]): void {
  if (!renderer || !modelParts.value.length || loadState.value !== 'ready') return;
  hiddenParts.value = renderer.setHiddenParts(ids);
  try { window.localStorage.setItem(partStorageKey(), JSON.stringify(hiddenParts.value)); }
  catch { /* Keep the selection in the current session if storage is unavailable. */ }
}

// GPU/Canvas objects and clocks remain outside reactive state and Pinia.
let renderer: AdaptiveRendererHost | null = null;
let mounted = false;
let loadAbort: AbortController | null = null;
let unsubscribePackChange: (() => void) | undefined;
let resizeObserver: ResizeObserver | null = null;
let frameRequest: number | null = null;
let lastFrame: number | null = null;
let lastDpr = 0;
let motionPreference: MediaQueryList | null = null;
let profile: RenderProfile = { maxFps: 30, resolutionScale: 1, reducedMotion: false };

function resize(): void {
  if (!renderer || !surface.value) return;
  const bounds = surface.value.getBoundingClientRect();
  lastDpr = window.devicePixelRatio || 1;
  if (bounds.width > 0 && bounds.height > 0) renderer.resize(bounds.width, bounds.height, lastDpr);
}

function stopFrames(): void {
  if (frameRequest !== null) window.cancelAnimationFrame(frameRequest);
  frameRequest = null;
  lastFrame = null;
}

function active(): boolean {
  return mounted && !!renderer && !props.paused && document.visibilityState === 'visible';
}

function frame(now: number): void {
  frameRequest = null;
  if (!active() || !renderer) return;
  if ((window.devicePixelRatio || 1) !== lastDpr) resize();
  if (lastFrame === null) {
    lastFrame = now;
    renderer.tick(0);
  } else if (now - lastFrame >= 1000 / profile.maxFps - 0.5) {
    // Visibility/pausing resets the clock; one slow frame cannot trigger a
    // giant accumulated animation catch-up unrelated to game time.
    renderer.tick(Math.min(0.25, (now - lastFrame) / 1000));
    lastFrame = now;
  }
  frameRequest = window.requestAnimationFrame(frame);
}

function syncAnimation(): void {
  if (!renderer) return;
  const running = active();
  renderer.setPaused(!running);
  if (!running) { clearLook(); stopFrames(); }
  else if (frameRequest === null) frameRequest = window.requestAnimationFrame(frame);
}

function syncQuality(): void {
  const reducedMotion = props.reducedMotion || (motionPreference?.matches ?? false);
  sourceMotionEnabled.value = !reducedMotion;
  profile = { maxFps: reducedMotion ? 15 : 30, resolutionScale: 1, reducedMotion };
  if (reducedMotion) clearLook();
  renderer?.setQuality(profile);
  resize();
}

function syncBaseAction(): void {
  renderer?.setBaseAction(props.dragging ? 'drag' : semanticIdForActivity(props.activity));
}

function acceptRenderState(state: AdaptiveRenderState): void {
  if (!mounted || state.characterId !== props.characterId) return;
  hasFrame.value = state.hasFrame;
  loadState.value = state.stage === 'fallback' ? 'failed' : state.stage;
  sourceMotions.value = state.stage === 'ready' ? renderer?.sourceMotions ?? [] : [];
  modelParts.value = state.stage === 'ready' ? renderer?.modelParts ?? [] : [];
  if (modelParts.value.length) restoreParts();
  else hiddenParts.value = [];
  renderer?.setAutomaticMotion(state.stage === 'ready' && props.automaticMotion);
  const target = outfitLoad;
  if (!target || target.characterId !== props.characterId || target.outfitId !== modelOutfit(props.characterId, props.outfitId)?.outfitId) return;
  window.clearTimeout(outfitNoticeTimer);
  loadedOutfitId.value = hasOutfitModelFrame(state) ? target.outfitId : undefined;
  outfitFeedback.value = outfitFeedbackFor(state, target.label, target.reason);
  if (outfitFeedback.value?.stage === 'ready') {
    outfitNoticeTimer = window.setTimeout(() => { outfitFeedback.value = null; }, 3500);
  }
}

async function replacePack(reason: OutfitLoadReason = 'initial'): Promise<void> {
  const instance = renderer;
  if (!instance || !mounted) return;
  loadAbort?.abort();
  const request = new AbortController();
  loadAbort = request;
  const characterId = props.characterId;
  const outfitId = props.outfitId;
  const outfit = modelOutfit(characterId, outfitId);
  outfitLoad = outfit ? { characterId, outfitId: outfit.outfitId, label: outfit.label, reason } : undefined;
  window.clearTimeout(outfitNoticeTimer);
  outfitFeedback.value = null;
  const isCurrent = () => mounted && loadAbort === request && !request.signal.aborted;
  clearLook();
  loadedOutfitId.value = undefined;
  selectedSourceMotion.value = undefined;
  instance.invalidate(characterId);
  try {
    const bridge = window.petDesktop?.role === 'pet' ? window.petDesktop : undefined;
    if (modelCharacter(characterId)) {
      const pack = await loadModelOutfitPack(bridge, characterId, outfitId, request.signal);
      if (!isCurrent()) return;
      await instance.loadPack(pack, request.signal);
      if (!isCurrent()) return;
    } else {
      const installed = await loadInstalledPack(bridge, characterId, request.signal).catch(() => null);
      if (!isCurrent()) return;
      if (installed) {
        await instance.loadPack(installed, request.signal);
        if (!isCurrent()) return;
      }
      if (!installed || loadState.value === 'failed') {
        const pack = await loadBuiltinPack(characterId, request.signal);
        if (!isCurrent()) return;
        await instance.loadPack(pack, request.signal);
      }
    }
  } catch {
    if (!isCurrent()) return;
    instance.showPortrait(characterId);
  }
  await nextTick();
  if (isCurrent()) emit('visual', { characterId, result: instance.hasFrame ? 'READY' : 'FALLBACK' });
}

function retryOutfit(): void {
  if (outfitFeedback.value?.stage === 'fallback') void replacePack('retry');
}

function hitTestClient(x: number, y: number): HitRegion | null {
  if (!renderer || !surface.value || !hasFrame.value
    || loadState.value !== 'ready' || renderer.activeCharacterId !== props.characterId) return null;
  const bounds = surface.value.getBoundingClientRect();
  if (x < bounds.left || x >= bounds.right || y < bounds.top || y >= bounds.bottom) return null;
  return renderer.hitTest(x - bounds.left, y - bounds.top);
}

function onClick(event: MouseEvent): void {
  if (!event.isTrusted || event.button !== 0 || props.dragging || !props.interactive || !active()) return;
  const region = hitTestClient(event.clientX, event.clientY);
  if (region) emit('touch', region.id);
}

function onLook(event: PointerEvent): void {
  if (!event.isTrusted || !event.isPrimary || props.dragging || !props.interactive || !active() || profile.reducedMotion
    || !renderer?.interactive || !surface.value) return;
  const bounds = surface.value.getBoundingClientRect();
  if (bounds.width > 0 && bounds.height > 0) {
    renderer?.setLook(2 * (event.clientX - bounds.left) / bounds.width - 1,
      1 - 2 * (event.clientY - bounds.top) / bounds.height);
  }
}

function clearLook(): void { renderer?.setLook(0, 0); }

function playSemantic(semanticId: string): boolean {
  if (!renderer || props.dragging || !active() || renderer.activeCharacterId !== props.characterId || loadState.value !== 'ready') return false;
  // Visual requests never act as domain command receipts or gate gameplay.
  void renderer.play({ requestId: crypto.randomUUID(), semanticId, loop: false, priority: 10, blendMs: 0 });
  return true;
}

function playSourceMotion(id: string): void {
  if (!profile.reducedMotion && sourceMotions.value.some(motion => motion.id === id) && playSemantic(id)) {
    selectedSourceMotion.value = id;
  }
}

function setVoiceMouth(sample: MouthSample | null): void {
  if (!renderer) return;
  if (!sample || !active() || renderer.activeCharacterId !== props.characterId || loadState.value !== 'ready') {
    renderer.clearMouth(); return;
  }
  renderer.setMouth(sample);
}

defineExpose({ outfitFeedback, retryOutfit, hitTestClient, playSemantic, setVoiceMouth, playSourceMotion, sourceMotions,
  sourceMotionEnabled, selectedSourceMotion, modelParts, hiddenParts, setHiddenParts });

watch([() => props.characterId, () => modelOutfit(props.characterId, props.outfitId)?.outfitId],
  ([characterId, outfitId], [previousCharacter, previousOutfit]) => {
  const changed = characterId === previousCharacter && outfitId !== previousOutfit;
  void replacePack(changed ? 'change' : 'initial');
});
watch([() => props.activity, () => props.dragging], ([activity, dragging], [previous]) => {
  syncBaseAction();
  if ((renderer?.backend === 'cubism-webgl' || renderer?.backend === 'gltf-webgl') && !dragging && activity !== null
    && (previous === 'REST' || previous === 'SLEEP') && activity !== 'REST' && activity !== 'SLEEP') {
    playSemantic('wake');
  }
});
watch([() => props.interactive, () => props.dragging], ([interactive, dragging]) => {
  if (!interactive || dragging) clearLook();
}, { flush: 'sync' });
watch(() => props.paused, syncAnimation);
watch(() => props.reducedMotion, syncQuality);
watch(() => props.automaticMotion, enabled => renderer?.setAutomaticMotion(enabled && loadState.value === 'ready'));

onMounted(() => {
  const stage = surface.value;
  if (!stage) return;
  mounted = true;
  renderer = new AdaptiveRendererHost({
    createSurface: (backend) => {
      const canvas = document.createElement('canvas');
      canvas.dataset.backend = backend;
      canvas.hidden = true;
      canvas.setAttribute('aria-hidden', 'true');
      stage.append(canvas);
      return { canvas, show: visible => { canvas.hidden = !visible; }, destroy: () => canvas.remove() };
    },
    createRenderer: async (backend, onHealth) => {
      if (backend === 'canvas2d') return new CanvasRenderer();
      if (backend === 'gltf-webgl') {
        const { GltfRenderer } = await import('../rendering/gltf-renderer');
        return new GltfRenderer(onHealth);
      }
      if (backend === 'cubism-webgl') {
        const [{ CubismRenderer }, { loadLocalCubismPreview }] = await Promise.all([
          import('../rendering/cubism-renderer'), import('../rendering/cubism-preview-runtime'),
        ]);
        return new CubismRenderer(await loadLocalCubismPreview(), onHealth);
      }
      const [{ PixiRenderer }, { createPixiV8Runtime }] = await Promise.all([
        import('../rendering/pixi-renderer'),
        import('../rendering/pixi-v8-runtime'),
      ]);
      return new PixiRenderer({ runtime: createPixiV8Runtime(), onHealth });
    },
    onState: acceptRenderState,
  });
  motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
  syncBaseAction();
  syncQuality();
  resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(stage);
  document.addEventListener('visibilitychange', syncAnimation);
  window.addEventListener('resize', resize);
  window.addEventListener('blur', clearLook);
  motionPreference.addEventListener('change', syncQuality);
  syncAnimation();
  if (window.petDesktop?.role === 'pet') {
    unsubscribePackChange = window.petDesktop.subscribeCharacterPackChanged(change => {
      if (change.characterId === props.characterId) void replacePack();
    });
  }
  void replacePack();
});

onBeforeUnmount(() => {
  mounted = false;
  window.clearTimeout(outfitNoticeTimer);
  unsubscribePackChange?.();
  loadAbort?.abort();
  stopFrames();
  resizeObserver?.disconnect();
  document.removeEventListener('visibilitychange', syncAnimation);
  window.removeEventListener('resize', resize);
  window.removeEventListener('blur', clearLook);
  motionPreference?.removeEventListener('change', syncQuality);
  renderer?.destroy();
  renderer = null;
});
</script>

<template>
  <div class="pet-visual" :data-load-state="loadState" :data-outfit-id="loadedOutfitId"
    :data-source-motion-count="sourceMotions.length" :data-source-motion="selectedSourceMotion">
    <div ref="surface" class="pet-stage" aria-label="角色动画" @click="onClick"
      @pointermove="onLook" @pointerleave="clearLook" @pointercancel="clearLook"></div>
    <div v-if="!hasFrame" class="initial-fallback" aria-hidden="true">
      <PetPortrait :character-id="characterId" :outfit-id="outfitId" :sleeping="activity === 'REST' || activity === 'SLEEP'" :paused="paused" />
    </div>
    <small v-if="loadState === 'failed' && !outfitFeedback" class="resource-notice" role="status">{{ modelRemoved ? '该角色没有可用的本地模型' : '角色素材暂不可用' }}</small>
  </div>
</template>

<style scoped>
.pet-visual { position: relative; width: 100%; height: 100%; min-height: 100px; overflow: hidden; }
.pet-stage { position: absolute; inset: 0; }
.pet-stage :deep(canvas) { position: absolute; width: 100%; height: 100%; }
.initial-fallback { position: absolute; inset: 0; pointer-events: none; }
.resource-notice { position: absolute; bottom: 1px; left: 50%; transform: translateX(-50%); white-space: nowrap; border-radius: 6px; padding: 2px 5px; background: #352b43dd; font-size: 10px; pointer-events: none; }
</style>
