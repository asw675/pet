import { AmbientLight, DirectionalLight, OrthographicCamera, Scene, WebGLRenderer } from 'three';
import type { ResolvedPack, ResolvedPackVariant } from '../../shared/resolve-character-pack';
import type { ActionController } from './action-controller';
import type { SourceMotionOption, VisualRenderer } from './adaptive-renderer-host';
import type { ActionRequest, ActionResult, MouthSample, RenderPose, RenderProfile } from './contract';
import { backingStoreSize, calculateModelGeometry, hitTestModel, modelToCss } from './geometry';
import { prepareGltfAvatar, type GltfAvatar } from './gltf-animation';
import { loadGltfAsset, type GltfAsset } from './gltf-asset';
import { createGltfActions, motionLengths } from './gltf-actions';
import { EmbeddedMotions } from './gltf-embedded-motions';
import { loadBorrowedMotions } from './borrowed-motions';
import { loadSourceMotions, mapSourceFace, SourceMotionPlayer } from './source-motions';
import { IdleMotion } from './idle-motion';
import type { PixiHealth } from './pixi-renderer';

type Variant = Extract<ResolvedPackVariant, { renderer: 'gltf' }>;
interface Active {
  readonly pack: ResolvedPack;
  readonly variant: Variant;
  readonly model: GltfAvatar;
  readonly asset: GltfAsset;
  readonly actions: ActionController;
  readonly menuMotions: readonly SourceMotionOption[];
  readonly source?: SourceMotionPlayer;
  readonly borrowed?: SourceMotionPlayer;
  readonly embedded?: EmbeddedMotions;
}

function hasVisiblePixels(gl: WebGL2RenderingContext, width: number, height: number): boolean {
  const row = new Uint8Array(width * 4);
  const step = Math.max(1, Math.floor(height / 12));
  for (let y = Math.floor(step / 2); y < height; y += step) {
    gl.readPixels(0, y, width, 1, gl.RGBA, gl.UNSIGNED_BYTE, row);
    for (let i = 3; i < row.length; i += 4) if (row[i]! > 8) return true;
  }
  return false;
}

function clampLook(value: number): number { return Math.max(-1, Math.min(1, value)); }

function poseRequestedMotion(source: SourceMotionPlayer, key: string, elapsedMs: number): void {
  const duration = source.motions.get(key)!.duration;
  const time = Math.min(duration, elapsedMs / 1000);
  source.pose(key, time, Math.min(1, time / 0.10, (duration - time) / 0.12));
}

/** Isolated WebGL canvas with the same CSS projection and hit-test geometry as the fallback. */
export class GltfRenderer implements VisualRenderer {
  private canvas: HTMLCanvasElement | undefined;
  private gpu: WebGLRenderer | undefined;
  private context: WebGL2RenderingContext | undefined;
  private readonly scene = new Scene();
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0.01, 24_000);
  private active: Active | undefined;
  private pending: AbortController | undefined;
  private destroyed = false;
  private lost = false;
  private frame = false;
  private firstFrame = false;
  private framingLift = 0;
  private paused = false;
  private viewport = { w: 0, h: 0 };
  private dpr = 1;
  private time = 0;
  private profile: RenderProfile = { maxFps: 30, resolutionScale: 1, reducedMotion: false };
  private pose: RenderPose = { x: 0, y: 0, scale: 1, facing: 1 };
  private base = 'idle';
  private baseSince = 0;
  private lookTarget = { x: 0, y: 0 };
  private look = { x: 0, y: 0 };
  private mouth: MouthSample | undefined;
  private mouthGeneration = -1;
  private mouthUntil = 0;
  private readonly idleMotion = new IdleMotion();
  private automaticMotion = false;
  private automaticRequestId: string | undefined;

  constructor(private readonly onHealth: (event: PixiHealth) => void) {}

  get activeCharacterId(): string | null { return this.active?.pack.manifest.characterId ?? null; }
  get activeVariant(): Variant | null { return this.active?.variant ?? null; }
  get hasDrawnFrame(): boolean { return this.frame; }
  get sourceMotions(): readonly SourceMotionOption[] {
    return this.active?.menuMotions ?? [];
  }
  get modelParts() { return this.active?.asset.parts.options ?? []; }
  setHiddenParts(ids: readonly string[]): readonly string[] {
    const hidden = this.active?.asset.parts.applyHidden(ids) ?? [];
    this.refresh();
    return hidden;
  }
  setAutomaticMotion(enabled: boolean): void {
    if (enabled === this.automaticMotion) return;
    this.automaticMotion = enabled;
    this.resetAutomaticMotion();
  }
  private resetAutomaticMotion(): void {
    if (this.automaticRequestId) this.active?.actions.cancel(this.automaticRequestId);
    this.automaticRequestId = undefined;
    this.idleMotion.reset();
  }

  async init(canvas: HTMLCanvasElement, profile: RenderProfile): Promise<void> {
    if (this.destroyed || this.canvas) throw new Error('GLB surface cannot initialize');
    const context = canvas.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: 'low-power' });
    if (!context || context.isContextLost()) throw new Error('GLB requires WebGL2');
    const gpu = new WebGLRenderer({ canvas, context, alpha: true, antialias: true, premultipliedAlpha: true });
    gpu.setClearColor(0x000000, 0);
    this.gpu = gpu;
    this.canvas = canvas;
    this.context = context;
    this.profile = { ...profile };
    this.camera.position.z = 10_000;
    // Keep the texture's painted colours while adding a soft front light for depth.
    const fill = new AmbientLight(0xffffff, 1.5);
    const key = new DirectionalLight(0xffffff, 1.15);
    key.position.set(0, 2, 5);
    this.scene.add(fill, key);
    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onRestored);
  }

  async loadPack(pack: ResolvedPack, signal: AbortSignal): Promise<void> {
    if (this.destroyed || this.lost || !this.gpu) throw new Error('GLB surface unavailable');
    signal.throwIfAborted();
    const variant = pack.variants.find(item => item.renderer === 'gltf');
    const bytes = variant && pack.readAsset(variant.entry);
    if (!variant || !bytes) throw new Error('GLB variant missing');
    this.pending?.abort();
    this.releaseModel();
    const load = new AbortController();
    const relay = () => load.abort(signal.reason);
    const deadline = setTimeout(() => load.abort(new Error('GLB loading timed out')), 15_000);
    signal.addEventListener('abort', relay, { once: true });
    this.pending = load;
    let asset: GltfAsset | undefined;
    try {
      const sourceData = loadSourceMotions(pack).catch(() => undefined);
      const borrowedData = loadBorrowedMotions(pack).catch(() => undefined);
      asset = await loadGltfAsset(bytes.buffer, load.signal, variant.bundledAnimations === true);
      const [data, borrowedLibrary] = await Promise.all([sourceData, borrowedData]);
      load.signal.throwIfAborted();
      if (this.pending !== load || this.destroyed || this.lost) throw new Error('GLB load was superseded');
      const model = prepareGltfAvatar(asset.model, {
        idleDetails: pack.manifest.characterId === 'jinxi', girlsFrontline2: variant.bundledAnimations === true,
      });
      const source = data ? new SourceMotionPlayer(data.data, asset.sourceJoints, data.preferBunny, mapSourceFace(asset.model)) : undefined;
      const borrowed = borrowedLibrary
        ? { player: new SourceMotionPlayer(borrowedLibrary.data, asset.sourceJoints, false), options: borrowedLibrary.options }
        : undefined;
      const embedded = variant.bundledAnimations && asset.animations.length
        ? new EmbeddedMotions(asset.model, asset.animations, model.idleFits) : undefined;
      const { actions, menuMotions } = createGltfActions(pack.manifest.actions, variant.id, source, borrowed, model, embedded);
      actions.setPaused(this.paused || this.profile.reducedMotion);
      this.active = { pack, variant, model, asset, actions, menuMotions,
        ...(source ? { source } : {}), ...(borrowed ? { borrowed: borrowed.player } : {}), ...(embedded ? { embedded } : {}) };
      this.scene.add(model.avatar);
      this.time = 0;
      this.idleMotion.reset();
      this.baseSince = 0;
      this.look = { x: 0, y: 0 };
      this.mouth = undefined;
      this.draw(0);
      if (!this.frame) throw new Error('GLB first frame unavailable');
    } catch (error) {
      if (asset && this.active?.asset === asset) this.releaseModel();
      else asset?.dispose();
      throw error;
    } finally {
      clearTimeout(deadline);
      signal.removeEventListener('abort', relay);
      if (this.pending === load) this.pending = undefined;
    }
  }

  resize(w: number, h: number, dpr: number): void { this.viewport = { w, h }; this.dpr = dpr; this.refresh(); }
  setPose(pose: RenderPose): void { this.pose = { ...pose }; this.refresh(); }
  setLook(x: number, y: number): void {
    if (Number.isFinite(x) && Number.isFinite(y)) this.lookTarget = { x: clampLook(x), y: clampLook(y) };
  }
  setBaseAction(semanticId: string): void {
    if (semanticId === this.base) return;
    this.base = Object.hasOwn(motionLengths, semanticId) ? semanticId : 'idle';
    this.baseSince = this.time;
    this.resetAutomaticMotion();
    if (this.profile.reducedMotion) this.refresh();
  }
  setExpression(): void { /* Facial morphs are driven by the current action and voice. */ }
  setMouth(sample: MouthSample): void {
    if (!this.active || this.paused || this.profile.reducedMotion || !Number.isSafeInteger(sample.generation)
      || sample.generation < 0 || sample.generation < this.mouthGeneration || !Number.isFinite(sample.atMs) || sample.atMs < 0
      || !Number.isFinite(sample.open) || sample.open < 0 || sample.open > 1
      || (sample.generation === this.mouthGeneration && (!this.mouth || sample.atMs <= this.mouth.atMs))) return;
    this.mouth = { ...sample };
    this.mouthGeneration = sample.generation;
    this.mouthUntil = this.time + 0.16;
  }
  clearMouth(): void { if (this.mouth) { this.mouth = undefined; this.refresh(); } }
  setQuality(profile: RenderProfile): void {
    if (this.profile.reducedMotion === profile.reducedMotion && this.profile.maxFps === profile.maxFps
      && this.profile.resolutionScale === profile.resolutionScale) return;
    this.profile = { ...profile };
    const actions = this.active?.actions;
    if (profile.reducedMotion) {
      this.resetAutomaticMotion();
      const request = actions?.current?.requestId;
      if (request) actions?.cancel(request);
      this.mouth = undefined;
      this.look = { x: 0, y: 0 };
      this.lookTarget = { x: 0, y: 0 };
    }
    actions?.setPaused(this.paused || profile.reducedMotion);
    this.refresh();
  }
  setPaused(value: boolean): void {
    if (this.paused === value) return;
    this.paused = value;
    if (value) this.resetAutomaticMotion();
    this.active?.actions.setPaused(value || this.profile.reducedMotion);
    if (value) this.clearMouth();
  }
  play(request: ActionRequest): Promise<ActionResult> {
    if (!this.active || this.destroyed || this.lost || this.paused) return Promise.resolve({ requestId: request.requestId, status: 'failed' });
    if (this.profile.reducedMotion) return Promise.resolve({ requestId: request.requestId, status: 'interrupted' });
    this.resetAutomaticMotion();
    return this.active.actions.play(request);
  }
  tick(dt: number): void {
    if (!this.active || this.paused || this.profile.reducedMotion || !Number.isFinite(dt) || dt <= 0) return;
    const step = Math.min(dt, 0.25);
    this.time += step;
    const follow = 1 - Math.exp(-12 * step);
    this.look.x += (this.lookTarget.x - this.look.x) * follow;
    this.look.y += (this.lookTarget.y - this.look.y) * follow;
    this.active.actions.tick(step);
    if (this.automaticMotion && this.base === 'idle' && !this.active.actions.current?.requestId) {
      const semanticId = this.idleMotion.tick(step, this.active.menuMotions);
      if (semanticId) {
        const requestId = this.automaticRequestId = 'idle-' + crypto.randomUUID();
        void this.active.actions.play({ requestId, semanticId, priority: 0, loop: false, blendMs: 0 }).then(() => {
          if (this.automaticRequestId === requestId) this.automaticRequestId = undefined;
        });
      }
    }
    this.refresh(step);
  }
  hitTest(x: number, y: number) {
    return this.active && this.frame
      ? hitTestModel(this.geometry(), { x, y: y + this.framingLift }, this.active.pack.manifest.hitRegions) : null;
  }
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.pending?.abort();
    this.canvas?.removeEventListener('webglcontextlost', this.onLost);
    this.canvas?.removeEventListener('webglcontextrestored', this.onRestored);
    this.releaseModel();
    this.gpu?.dispose();
    this.gpu?.forceContextLoss();
    this.gpu = undefined;
    this.canvas = undefined;
    this.context = undefined;
  }

  private onLost = (event: Event): void => {
    event.preventDefault();
    if (this.destroyed || this.lost) return;
    this.lost = true;
    this.pending?.abort();
    this.releaseModel();
    this.onHealth('context-lost');
  };
  private onRestored = (): void => {
    if (!this.lost || this.destroyed) return;
    this.lost = false;
    this.onHealth('context-restored');
  };
  private releaseModel(): void {
    this.resetAutomaticMotion();
    const asset = this.active;
    this.active = undefined;
    this.frame = false;
    this.firstFrame = false;
    if (!asset) return;
    this.scene.remove(asset.model.avatar);
    asset.actions.destroy();
    asset.embedded?.dispose();
    asset.asset.dispose();
  }
  private geometry() {
    const manifest = this.active?.pack.manifest;
    return manifest ? calculateModelGeometry(this.viewport, manifest.logicalSize, manifest.anchor, this.pose) : null;
  }
  private draw(dt: number): void {
    const { gpu, active, context, canvas } = this;
    const geometry = this.geometry();
    const size = backingStoreSize(this.viewport, this.dpr, this.profile.resolutionScale);
    if (!gpu || !canvas || !active || !context || !geometry || !size || this.destroyed || this.lost) {
      this.frame = false;
      return;
    }
    if (context.isContextLost()) throw new Error('GLB context unavailable');
    if (canvas.width !== size.w || canvas.height !== size.h) gpu.setSize(size.w, size.h, false);
    const { viewport, logicalSize } = geometry;
    this.camera.left = -viewport.w / 2;
    this.camera.right = viewport.w / 2;
    this.camera.top = viewport.h / 2;
    this.camera.bottom = -viewport.h / 2;
    this.camera.updateProjectionMatrix();
    const girlsFrontline2 = active.variant.bundledAnimations === true;
    const feet = modelToCss(geometry, { x: logicalSize.w * 0.5, y: logicalSize.h * (girlsFrontline2 ? 0.93 : 0.965) });
    const scale = geometry.scale * Math.min(0.86 * logicalSize.w / active.model.width,
      (girlsFrontline2 ? 0.82 : 0.92) * logicalSize.h / active.model.height);
    const avatar = active.model.avatar;
    avatar.scale.set(scale * geometry.facing, scale, scale);
    avatar.position.set(feet.x - viewport.w / 2, viewport.h / 2 - feet.y, 0);
    const action = active.actions.current;
    const override = action && action.requestId !== null ? action : undefined;
    const source = active.source;
    // Dorm controllers play their expression layer independently. Keep the
    // current body action and its clock running while a face is selected.
    const faceAction = override && source?.motions.get(override.clipId)?.faceOnly ? override : undefined;
    const expression = override?.semanticId.startsWith('expression.') ? override : undefined;
    const bodyAction = faceAction || expression ? undefined : override;
    const embeddedKey = bodyAction && active.embedded?.clips.has(bodyAction.clipId) ? bodyAction.clipId : undefined;
    const borrowedKey = bodyAction?.clipId.startsWith('borrowed.') ? 'source.' + bodyAction.clipId.slice('borrowed.'.length) : undefined;
    const sourceKey = borrowedKey ? undefined : source?.motionFor(bodyAction?.semanticId ?? this.base);
    source?.restore();
    active.borrowed?.restore();
    active.embedded?.restore();
    active.model.animate({ seconds: this.time, dt, lookX: this.look.x * geometry.facing, lookY: this.look.y,
      base: sourceKey || embeddedKey ? 'idle' : bodyAction && !bodyAction.clipId.startsWith('tap.') ? bodyAction.clipId : this.base,
      still: this.profile.reducedMotion,
      mouth: !this.paused && this.mouth && this.time < this.mouthUntil ? this.mouth.open : 0,
      ...(bodyAction && !sourceKey && !borrowedKey && !embeddedKey
        ? { action: { name: bodyAction.clipId, progress: bodyAction.elapsedInFrameMs / (motionLengths[bodyAction.clipId] ?? 1) } }
        : {}),
      ...(expression ? { expression: { name: expression.clipId,
        progress: expression.elapsedInFrameMs / (motionLengths[expression.clipId] ?? 1) } } : {}),
    });
    if (!this.profile.reducedMotion && active.embedded) {
      if (embeddedKey && bodyAction) active.embedded.pose(embeddedKey, bodyAction.elapsedInFrameMs / 1000);
      else if (!bodyAction && this.base === 'idle' && active.embedded.idle) {
        active.embedded.pose(active.embedded.idle, this.time - this.baseSince, true);
      }
    }
    if (!this.profile.reducedMotion && borrowedKey && bodyAction && active.borrowed) {
      poseRequestedMotion(active.borrowed, borrowedKey, bodyAction.elapsedInFrameMs);
    }
    if (!this.profile.reducedMotion && source) {
      if (sourceKey) {
        if (bodyAction) poseRequestedMotion(source, sourceKey, bodyAction.elapsedInFrameMs);
        else {
          const elapsed = this.time - this.baseSince;
          source.pose(sourceKey, elapsed % source.motions.get(sourceKey)!.duration, Math.min(0.90, elapsed / 0.16));
        }
      }
      if (faceAction) poseRequestedMotion(source, faceAction.clipId, faceAction.elapsedInFrameMs);
    }
    const ground = active.model.footFloor();
    this.framingLift = ground === undefined ? 0 : Math.min(viewport.h * 0.18, Math.max(0, -viewport.h * 0.475 - ground));
    avatar.position.y += this.framingLift;
    gpu.render(this.scene, this.camera);
    if (!this.firstFrame) {
      if (!hasVisiblePixels(context, size.w, size.h)) throw new Error('GLB drew no visible pixels');
      this.firstFrame = true;
    }
    this.frame = true;
  }
  private refresh(dt = 0): void {
    if (!this.active || this.destroyed || this.lost) return;
    try { this.draw(dt); }
    catch { this.releaseModel(); this.onHealth('render-error'); }
  }
}
