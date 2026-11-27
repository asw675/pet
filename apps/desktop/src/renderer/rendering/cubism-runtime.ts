import type { ResolvedPack, ResolvedPackVariant } from '../../shared/resolve-character-pack';
import type { CubismMotionFile } from '../../shared/cubism-model-settings';
import type { ModelGeometry } from './geometry';
import { modelToCss } from './geometry';

type CubismVariant = Extract<ResolvedPackVariant, { renderer: 'cubism' }>;

interface CoreCanvasInfo {
  readonly CanvasWidth: number;
  readonly CanvasHeight: number;
  readonly CanvasOriginX?: number;
  readonly CanvasOriginY?: number;
  readonly PixelsPerUnit: number;
}
interface FrameworkModel {
  getModel(): { readonly canvasinfo: CoreCanvasInfo; readonly parameters: { readonly ids: readonly string[] } };
  getParameterCount(): number;
  getParameterValueByIndex(index: number): number;
  getParameterMaximumValue(index: number): number;
  getParameterMinimumValue(index: number): number;
  getDrawableCount(): number;
  getDrawableVertexCount(index: number): number;
  setParameterValueByIndex(index: number, value: number, weight?: number): void;
  loadParameters(): void;
  saveParameters(): void;
  update(): void;
}
interface Moc {
  createModel(): FrameworkModel | null;
  deleteModel(model: FrameworkModel): void;
  release(): void;
}
interface Matrix {
  getArray(): Float32Array;
}
interface SdkRenderer {
  initialize(model: FrameworkModel): void;
  startUp(gl: WebGL2RenderingContext): void;
  bindTexture(index: number, texture: WebGLTexture): void;
  setIsPremultipliedAlpha(value: boolean): void;
  setRenderTargetSize(width: number, height: number): void;
  setMvpMatrix(matrix: Matrix): void;
  setRenderState(framebuffer: WebGLFramebuffer | null, viewport: number[]): void;
  loadShaders(path: string): void;
  drawModel(path: string): void;
  release(): void;
}
interface Physics {
  evaluate(model: FrameworkModel, seconds: number): void;
  release(): void;
}
interface Pose {
  updateParameters(model: FrameworkModel, seconds: number): void;
}
interface Motion {
  getLoopDuration(): number;
  setLoop(loop: boolean): void;
  setFadeInTime(seconds: number): void;
  setFadeOutTime(seconds: number): void;
  setWeight(weight: number): void;
  release(): void;
}
interface ActionMotion extends Motion {
  setEffectIds(eyeBlink: unknown[], lipSync: unknown[]): void;
}
interface MotionManager {
  startMotionPriority(motion: Motion, autoDelete: boolean, priority: number): unknown;
  isFinishedByHandle(handle: unknown): boolean;
  setEventCallback(callback: () => void): void;
  updateMotion(model: FrameworkModel, seconds: number): boolean;
  stopAllMotions(): void;
  release(): void;
}
interface ExpressionManager {
  startMotion(motion: Motion, autoDelete: boolean): unknown;
  updateMotion(model: FrameworkModel, seconds: number): boolean;
  stopAllMotions(): void;
  release(): void;
}

/** The small structural surface used from a developer-supplied Cubism Web R5
 * SDK. No SDK type file or implementation is a repository dependency. */
export interface CubismSdkBindings {
  readonly framework: {
    isStarted(): boolean;
    isInitialized(): boolean;
    startUp(): boolean;
    initialize(): void;
    getIdManager(): { getId(name: string): unknown };
  };
  readonly moc: { create(bytes: ArrayBuffer, checkConsistency: true): Moc | null };
  readonly Renderer: new (width: number, height: number) => SdkRenderer;
  readonly Matrix: new () => Matrix;
  readonly shaders: { getInstance(): {
    getShader(gl: WebGL2RenderingContext): { _isShaderLoaded: boolean; release(): void } | undefined;
    readonly _shaderMap: Map<WebGL2RenderingContext, unknown>;
  } };
  readonly physics: { create(bytes: ArrayBuffer, length: number): Physics | null };
  readonly pose: { create(bytes: ArrayBuffer, length: number): Pose | null };
  readonly motion: { create(bytes: ArrayBuffer, size: number, finish: undefined, begin: undefined, checkConsistency: true): ActionMotion | null };
  readonly MotionManager: new () => MotionManager;
  readonly expression: { create(bytes: ArrayBuffer, length: number): Motion | null };
  readonly ExpressionManager: new () => ExpressionManager;
}

export interface CubismFrame {
  readonly seconds: number;
  readonly dt: number;
  readonly look: { readonly x: number; readonly y: number };
  readonly mouth: number;
  readonly sleep: boolean;
  readonly tap?: { readonly area: 'head' | 'body'; readonly strength: number };
  readonly still: boolean;
}
export interface CubismSession {
  draw(geometry: ModelGeometry, width: number, height: number, frame: CubismFrame): void;
  play(group: string, loop: boolean): number | null;
  stopMotions(): void;
  expression(name: string, weight: number): void;
  destroy(): void;
}
export interface CubismRuntime {
  load(gl: WebGL2RenderingContext, pack: ResolvedPack, variant: CubismVariant, signal: AbortSignal): Promise<CubismSession>;
}

interface MotionTakes {
  readonly files: Map<string, CubismMotionFile>;
  remaining: CubismMotionFile[];
  lastPath?: string;
}
interface PlayingTake {
  readonly handle: unknown;
  readonly parameters: ReadonlySet<string>;
}

function shuffleTakes(takes: MotionTakes): CubismMotionFile[] {
  const files = [...takes.files.values()];
  for (let i = files.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [files[i], files[j]] = [files[j]!, files[i]!];
  }
  if (files.length > 1 && files.at(-1)?.path === takes.lastPath) files.unshift(files.pop()!);
  return files;
}

function authoredParameters(resource: ArrayBuffer, eyeIds: readonly string[], mouthIds: readonly string[]): ReadonlySet<string> {
  // The pack loader already checked the shape, counters and size of the motion JSON.
  const { Curves } = JSON.parse(new TextDecoder().decode(resource)) as {
    Curves: readonly { Target?: string; Id?: string }[];
  };
  const parameters = new Set<string>();
  for (const { Target, Id } of Curves) {
    if (Target === 'Parameter' && Id) parameters.add(Id);
    if (Target === 'Model' && Id === 'EyeBlink') for (const id of eyeIds) parameters.add(id);
    if (Target === 'Model' && Id === 'LipSync') for (const id of mouthIds) parameters.add(id);
  }
  return parameters;
}

function guarded(callback: () => void): void { try { callback(); } catch { /* independent cleanup */ } }

function bytes(pack: ResolvedPack, path: string): ArrayBuffer {
  const data = pack.readAsset(path);
  if (!data) throw new Error('Missing verified Cubism resource');
  return data.buffer;
}

function waitForShaders(check: () => boolean, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const until = performance.now() + 5000;
    const poll = () => {
      try {
        signal.throwIfAborted();
        if (check()) resolve();
        else if (performance.now() >= until) reject(new Error('Cubism shader initialization timed out'));
        else setTimeout(poll, 32);
      } catch (error) { reject(error); }
    };
    poll();
  });
}

function loadTexture(gl: WebGL2RenderingContext, bitmap: ImageBitmap): WebGLTexture {
  const texture = gl.createTexture();
  if (!texture) throw new Error('Cubism texture allocation failed');
  try {
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
    return texture;
  } catch (error) {
    gl.deleteTexture(texture);
    throw error;
  }
}

function fitMatrix(matrix: Matrix, info: CoreCanvasInfo, geometry: ModelGeometry): void {
  const { w, h } = geometry.logicalSize;
  const origin = modelToCss(geometry, {
    x: w * (info.CanvasOriginX ?? info.CanvasWidth / 2) / info.CanvasWidth,
    y: h * (info.CanvasOriginY ?? info.CanvasHeight / 2) / info.CanvasHeight,
  });
  const values = matrix.getArray();
  values[0] = 2 * geometry.scale * geometry.facing * w * info.PixelsPerUnit / info.CanvasWidth / geometry.viewport.w;
  values[5] = 2 * geometry.scale * h * info.PixelsPerUnit / info.CanvasHeight / geometry.viewport.h;
  values[12] = 2 * origin.x / geometry.viewport.w - 1;
  values[13] = 1 - 2 * origin.y / geometry.viewport.h;
}

function visibleAlpha(gl: WebGL2RenderingContext, width: number, height: number): boolean {
  // First-frame sanity check only. Check sparse rows to bound GPU readback.
  const row = new Uint8Array(width * 4);
  const step = Math.max(1, Math.floor(height / 16));
  for (let y = Math.floor(step / 2); y < height; y += step) {
    gl.readPixels(0, y, width, 1, gl.RGBA, gl.UNSIGNED_BYTE, row);
    for (let x = 3; x < row.length; x += 4) if (row[x]! > 8) return true;
  }
  return false;
}

export function createCubismRuntime(sdk: CubismSdkBindings, shaderPath: string): CubismRuntime {
  if (!sdk.framework.isStarted() && !sdk.framework.startUp()) throw new Error('Cubism Framework startup failed');
  if (!sdk.framework.isInitialized()) sdk.framework.initialize();
  return {
    async load(gl, pack, variant, signal) {
      signal.throwIfAborted();
      const textures: WebGLTexture[] = [];
      let moc: Moc | null = null, model: FrameworkModel | null = null, renderer: SdkRenderer | undefined;
      let physics: Physics | null = null, pose: Pose | null = null;
      let motionManager: MotionManager | undefined, expressionManager: ExpressionManager | undefined;
      let disposed = false;
      const destroy = () => {
        if (disposed) return;
        disposed = true;
        guarded(() => motionManager?.release());
        guarded(() => expressionManager?.release());
        guarded(() => physics?.release());
        guarded(() => renderer?.release());
        for (const texture of textures) guarded(() => gl.deleteTexture(texture));
        if (moc && model) guarded(() => moc!.deleteModel(model!));
        guarded(() => moc?.release());
        const shaders = sdk.shaders.getInstance();
        guarded(() => shaders.getShader(gl)?.release());
        // R5 owns each shader through a per-context map. Drop just this slot.
        guarded(() => { shaders._shaderMap.delete(gl); });
      };
      signal.addEventListener('abort', destroy, { once: true });
      try {
        moc = sdk.moc.create(bytes(pack, variant.model.moc), true);
        if (!moc) throw new Error('Cubism rejected corrupt or incompatible MOC3');
        const activeModel = model = moc.createModel();
        if (!activeModel) throw new Error('Cubism model creation failed');
        const info = activeModel.getModel().canvasinfo;
        if (![info.CanvasWidth, info.CanvasHeight, info.PixelsPerUnit].every(value => Number.isFinite(value) && value > 0)
          || !Number.isSafeInteger(activeModel.getParameterCount()) || activeModel.getParameterCount() < 0
          || activeModel.getParameterCount() > 2048) {
          throw new Error('Invalid Cubism model size');
        }
        const drawables = activeModel.getDrawableCount();
        if (!Number.isSafeInteger(drawables) || drawables < 1 || drawables > 1024) throw new Error('Invalid Cubism drawable count');
        let vertices = 0;
        for (let i = 0; i < drawables; i++) {
          const count = activeModel.getDrawableVertexCount(i);
          if (!Number.isSafeInteger(count) || count < 0 || count > 65_535) throw new Error('Invalid Cubism drawable vertices');
          vertices += count;
        }
        if (!Number.isSafeInteger(vertices) || vertices < 3 || vertices > 250_000) throw new Error('Invalid Cubism vertex budget');
        const r = renderer = new sdk.Renderer(gl.drawingBufferWidth, gl.drawingBufferHeight);
        r.initialize(activeModel);
        r.startUp(gl);
        r.setIsPremultipliedAlpha(true);
        for (const item of variant.textures) {
          const bitmap = await createImageBitmap(new Blob([bytes(pack, item.path)], { type: 'image/png' }),
            { premultiplyAlpha: 'premultiply' });
          try {
            signal.throwIfAborted();
            if (bitmap.width !== item.size.w || bitmap.height !== item.size.h) throw new Error('Cubism texture dimensions differ');
            const texture = loadTexture(gl, bitmap);
            textures.push(texture);
            r.bindTexture(textures.length - 1, texture);
          } finally { bitmap.close(); }
        }
        if (variant.model.physics) {
          const resource = bytes(pack, variant.model.physics);
          physics = sdk.physics.create(resource, resource.byteLength);
        }
        if (variant.model.pose) {
          const resource = bytes(pack, variant.model.pose);
          pose = sdk.pose.create(resource, resource.byteLength);
        }
        const motions = motionManager = new sdk.MotionManager();
        // R5 invokes this on authored timeline events. They have no desktop side effects.
        motions.setEventCallback(() => {});
        const expressions = expressionManager = new sdk.ExpressionManager();
        activeModel.saveParameters();
        r.loadShaders(shaderPath);
        await waitForShaders(() => !gl.isContextLost() && sdk.shaders.getInstance().getShader(gl)?._isShaderLoaded === true, signal);
        const matrix = new sdk.Matrix();
        const parameterIds = new Map(activeModel.getModel().parameters.ids.map((name, index) => [name, index]));
        const set = (id: string, value: number, additive = false) => {
          const index = parameterIds.get(id);
          if (index === undefined) return;
          const low = activeModel.getParameterMinimumValue(index), high = activeModel.getParameterMaximumValue(index);
          const next = additive ? value + activeModel.getParameterValueByIndex(index) : value;
          activeModel.setParameterValueByIndex(index, Math.max(low, Math.min(high, next)));
        };
        const eyeIds = variant.model.eyeBlink.length ? variant.model.eyeBlink : ['ParamEyeLOpen', 'ParamEyeROpen'];
        const mouthIds = variant.model.lipSync.length ? variant.model.lipSync : ['ParamMouthOpenY'];
        const idManager = sdk.framework.getIdManager();
        const eyeEffects = eyeIds.map(id => idManager.getId(id));
        const mouthEffects = mouthIds.map(id => idManager.getId(id));
        const motionTakes = new Map<string, MotionTakes>();
        for (const [name, files] of Object.entries(variant.model.motions)) {
          const unique = new Map(files.map(file => [file.path, file]));
          motionTakes.set(name, { files: unique, remaining: [] });
        }
        const parameterCache = new Map<string, ReadonlySet<string>>();
        let playing: PlayingTake | undefined, fading: PlayingTake | undefined;
        let repeatGroup: string | undefined;
        const stopMotions = () => {
          motions.stopAllMotions();
          playing = fading = undefined;
          repeatGroup = undefined;
        };
        const startTake = (group: string, loop: boolean): number | null => {
          const takes = motionTakes.get(group);
          if (!takes) return null;
          while (takes.files.size) {
            if (takes.remaining.length === 0) takes.remaining = shuffleTakes(takes);
            const file = takes.remaining.pop()!;
            let motion: ActionMotion | null = null;
            let parameters: ReadonlySet<string>;
            let duration: number;
            try {
              const resource = bytes(pack, file.path);
              parameters = parameterCache.get(file.path) ?? authoredParameters(resource, eyeIds, mouthIds);
              parameterCache.set(file.path, parameters);
              motion = sdk.motion.create(resource, resource.byteLength, undefined, undefined, true);
              duration = motion?.getLoopDuration() ?? 0;
            } catch {
              duration = 0;
              parameters = new Set();
            }
            if (motion && Number.isFinite(duration) && duration > 0 && duration <= 60) {
              const cycle = loop && takes.files.size > 1;
              motion.setLoop(loop && !cycle);
              motion.setEffectIds(eyeEffects, mouthEffects);
              if (file.fadeInTime !== undefined && file.fadeInTime >= 0) motion.setFadeInTime(file.fadeInTime);
              if (file.fadeOutTime !== undefined && file.fadeOutTime >= 0) motion.setFadeOutTime(file.fadeOutTime);
              // The SDK fades out the previous take. Keep the queue bounded even
              // when several interactions arrive before another frame is drawn.
              if (fading && !motions.isFinishedByHandle(fading.handle)) stopMotions();
              fading = playing && !motions.isFinishedByHandle(playing.handle) ? playing : undefined;
              playing = { handle: motions.startMotionPriority(motion, true, 1), parameters };
              repeatGroup = cycle ? group : undefined;
              takes.lastPath = file.path;
              return duration;
            }
            if (motion) guarded(() => motion?.release());
            takes.files.delete(file.path);
          }
          return null;
        };
        let ready = false;
        return {
          draw(geometry, width, height, frame) {
            if (disposed || gl.isContextLost()) throw new Error('Cubism surface unavailable');
            activeModel.loadParameters();
            if (!frame.still) {
              if (playing && motions.isFinishedByHandle(playing.handle)) playing = undefined;
              if (fading && motions.isFinishedByHandle(fading.handle)) fading = undefined;
              if (!playing && repeatGroup && frame.dt > 0 && startTake(repeatGroup, true) === null) repeatGroup = undefined;
            }
            const updated = !frame.still && motions.updateMotion(activeModel, frame.dt);
            const owns = (id: string) => updated && (playing?.parameters.has(id) === true || fading?.parameters.has(id) === true);
            const blink = Math.min(1, Math.abs(frame.seconds % 4.6 - 4.1) / 0.10);
            for (const id of eyeIds) {
              if (!owns(id) && (frame.sleep || !frame.still)) set(id, frame.sleep ? 0 : blink);
            }
            if (!frame.still) {
              if (!owns('ParamBreath')) set('ParamBreath', 0.5 + Math.sin(frame.seconds * 1.7) * 0.45);
              const sway = updated || frame.sleep ? 0 : 1;
              const x = frame.sleep ? 0 : frame.look.x;
              const y = frame.sleep ? 0 : frame.look.y;
              set('ParamAngleX', x * (owns('ParamAngleX') ? 10 : 18) + sway * Math.sin(frame.seconds * 1.05) * 2, true);
              set('ParamAngleY', y * (owns('ParamAngleY') ? 7 : 12) + sway * Math.sin(frame.seconds * 0.8) * 1.5, true);
              set('ParamAngleZ', sway * Math.sin(frame.seconds * 0.7) * 2.5, true);
              set('ParamEyeBallX', x * (owns('ParamEyeBallX') ? 0.6 : 1), true);
              set('ParamEyeBallY', y * (owns('ParamEyeBallY') ? 0.6 : 1), true);
              if (frame.tap) {
                const strength = frame.tap.strength;
                if (frame.tap.area === 'head') set('ParamAngleY', -8 * strength, true);
                else {
                  set('ParamBodyAngleX', 6 * strength, true);
                  set('ParamAngleZ', -5 * strength, true);
                }
                set('ParamMouthForm', 0.65 * strength, true);
              }
              expressions.updateMotion(activeModel, frame.dt);
              // Voiced speech can open the mouth further while keeping the
              // authored pose when no voice is currently opening it.
              if (frame.mouth > 0) {
                for (const id of mouthIds) {
                  const index = parameterIds.get(id);
                  if (index !== undefined) set(id, Math.max(frame.mouth, activeModel.getParameterValueByIndex(index)));
                }
              }
              if (frame.dt > 0) physics?.evaluate(activeModel, frame.dt);
              if (frame.dt > 0) pose?.updateParameters(activeModel, frame.dt);
            }
            activeModel.update();
            fitMatrix(matrix, info, geometry);
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.viewport(0, 0, width, height);
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
            r.setRenderTargetSize(width, height);
            r.setRenderState(null, [0, 0, width, height]);
            r.setMvpMatrix(matrix);
            r.drawModel(shaderPath);
            if (!ready) {
              ready = visibleAlpha(gl, width, height);
              if (!ready) throw new Error('Cubism did not draw visible pixels');
            }
          },
          play(group, loop) {
            return disposed ? null : startTake(group, loop);
          },
          stopMotions() { if (!disposed) stopMotions(); },
          expression(name, weight) {
            if (disposed) return;
            const path = variant.model.expressions[name];
            if (!path) return;
            const resource = bytes(pack, path);
            const motion = sdk.expression.create(resource, resource.byteLength);
            if (motion) { motion.setWeight(weight); expressions.startMotion(motion, true); }
          },
          destroy,
        };
      } catch (error) { destroy(); throw error; }
      finally { signal.removeEventListener('abort', destroy); }
    },
  };
}
