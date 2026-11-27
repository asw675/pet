import { describe, expect, it, vi } from 'vitest';
import { AdaptiveRendererHost, type RenderBackend, type VisualRenderer } from '../src/renderer/rendering/adaptive-renderer-host';
import { CubismRenderer } from '../src/renderer/rendering/cubism-renderer';
import { createCubismRuntime, type CubismRuntime, type CubismSdkBindings, type CubismSession } from '../src/renderer/rendering/cubism-runtime';
import { calculateModelGeometry } from '../src/renderer/rendering/geometry';
import type { ResolvedPack, ResolvedPackVariant } from '../src/shared/resolve-character-pack';

const profile = { resolutionScale: 1, reducedMotion: false, maxFps: 30 } as const;
const variant: Extract<ResolvedPackVariant, { renderer: 'cubism' }> = {
  renderer: 'cubism', id: 'live2d', entry: 'assets/live2d/test.model3.json', textures: [],
  model: { moc: 'assets/live2d/test.moc3', textures: [], eyeBlink: [], lipSync: [], expressions: {}, motions: {}, dependencies: [] },
};
const fallback: Extract<ResolvedPackVariant, { renderer: 'static' }> = {
  renderer: 'static', id: 'still', entry: 'assets/still.png', imagePath: 'assets/still.png', imageSize: { w: 4, h: 4 },
};
const pack: ResolvedPack = {
  variants: [variant, fallback], readAsset: () => undefined,
  manifest: { schemaVersion: 1, characterId: 'star-singer', packVersion: '1.2.0', minAppVersion: '0.0.0',
    displayName: { 'zh-CN': '星咏' }, thumbnail: fallback.imagePath, anchor: { x: 0.5, y: 1 }, logicalSize: { w: 4, h: 4 },
    hitRegions: [{ id: 'head', rect: [0, 0, 1, 1] }],
    actions: { idle: { still: 'idle', live2d: 'idle' }, 'tap.head': { live2d: 'tap-head' } }, cgIds: [],
    variants: [{ id: variant.id, renderer: 'cubism', entry: variant.entry }, { id: fallback.id, renderer: 'static', entry: fallback.entry }],
    files: [], license: { owner: 'Local tests', reference: 'Synthetic model' } },
};

function canvas() {
  const gl = {} as WebGL2RenderingContext;
  const surface = Object.assign(new EventTarget(), { getContext: vi.fn(() => gl), width: 0, height: 0 });
  return { gl, surface: surface as unknown as HTMLCanvasElement };
}

function mockRuntime() {
  const session = {
    draw: vi.fn<CubismSession['draw']>(), play: vi.fn<CubismSession['play']>(group => group === 'idle' ? null : 0.30),
    stopMotions: vi.fn(), expression: vi.fn(), destroy: vi.fn(),
  };
  const load = vi.fn<CubismRuntime['load']>().mockResolvedValue(session);
  return { load, session };
}

interface TestTake {
  readonly name: string;
  readonly curves?: readonly { readonly Target: 'Parameter' | 'Model'; readonly Id: string }[];
  readonly values?: Record<string, number>;
  readonly unusable?: boolean;
}

async function createTestSession(groups: Record<string, readonly TestTake[]>, defaults: Record<string, number> = {}) {
  const ids = Object.keys(defaults), values = { ...defaults };
  const noop = () => {};
  const assets = new Map([[variant.model.moc, new Uint8Array(64)]]);
  const motions = Object.fromEntries(Object.entries(groups).map(([group, takes]) => [group, takes.map(take => {
    const path = `assets/live2d/${take.name}.motion3.json`;
    assets.set(path, new TextEncoder().encode(JSON.stringify({ ...take, Curves: take.curves ?? [] })));
    return { path };
  })]));
  const model = {
    getModel: () => ({ canvasinfo: { CanvasWidth: 4, CanvasHeight: 4, PixelsPerUnit: 1 }, parameters: { ids } }),
    getParameterCount: () => ids.length, getParameterValueByIndex: (index: number) => values[ids[index]!]!,
    getParameterMinimumValue: () => -30, getParameterMaximumValue: () => 30,
    getDrawableCount: () => 1, getDrawableVertexCount: () => 3,
    setParameterValueByIndex: (index: number, value: number) => { values[ids[index]!] = value; },
    loadParameters: () => { Object.assign(values, defaults); }, saveParameters: noop, update: noop,
  };
  type ActionMotion = NonNullable<ReturnType<CubismSdkBindings['motion']['create']>>;
  const starts: Array<{ name: string; loop: boolean; eyeEffects: unknown[]; lipEffects: unknown[] }> = [];
  const available = new Set<ActionMotion>();
  const started = new WeakMap<ActionMotion, { readonly data: TestTake; readonly info: typeof starts[number] }>();
  let last: ActionMotion | undefined;
  const sdk: CubismSdkBindings = {
    framework: { isStarted: () => true, isInitialized: () => true, startUp: () => true, initialize: noop,
      getIdManager: () => ({ getId: name => name }) },
    moc: { create: () => ({ createModel: () => model, deleteModel: noop, release: noop }) },
    Renderer: class {
      initialize = noop; startUp = noop; bindTexture = noop; setIsPremultipliedAlpha = noop;
      setRenderTargetSize = noop; setMvpMatrix = noop; setRenderState = noop; loadShaders = noop;
      drawModel = noop; release = noop;
    },
    Matrix: class { getArray = () => new Float32Array(16); },
    shaders: { getInstance: () => ({ getShader: () => ({ _isShaderLoaded: true, release: noop }), _shaderMap: new Map() }) },
    physics: { create: () => null }, pose: { create: () => null },
    motion: { create(resource) {
      const data = JSON.parse(new TextDecoder().decode(resource)) as TestTake;
      if (data.unusable) return null;
      const info = { name: data.name, loop: false, eyeEffects: [], lipEffects: [] } as typeof starts[number];
      const motion = {
        getLoopDuration: () => 0.6,
        setLoop: (loop: boolean) => { info.loop = loop; },
        setEffectIds: (eye: unknown[], lip: unknown[]) => { info.eyeEffects = eye; info.lipEffects = lip; },
        setFadeInTime: noop, setFadeOutTime: noop, setWeight: noop, release: noop,
      };
      started.set(motion, { data, info });
      return motion;
    } },
    MotionManager: class {
      startMotionPriority(motion: ActionMotion) {
        starts.push(started.get(motion)!.info);
        available.add(motion);
        return last = motion;
      }
      isFinishedByHandle(handle: unknown) { return !available.has(handle as ActionMotion); }
      setEventCallback = noop;
      updateMotion() {
        for (const motion of available) Object.assign(values, started.get(motion)!.data.values);
        return available.size > 0;
      }
      stopAllMotions() { available.clear(); }
      release = noop;
    },
    expression: { create: () => null },
    ExpressionManager: class { startMotion = noop; updateMotion = () => false; stopAllMotions = noop; release = noop; },
  };
  const gl = {
    isContextLost: () => false, bindFramebuffer: noop, viewport: noop, clearColor: noop, clear: noop,
    readPixels: (_x: number, _y: number, _w: number, _h: number, _format: number, _type: number, row: Uint8Array) => row.fill(255),
  } as unknown as WebGL2RenderingContext;
  const session = await createCubismRuntime(sdk, 'test-shaders').load(gl,
    { ...pack, readAsset: path => assets.get(path) }, { ...variant, model: { ...variant.model, motions } }, new AbortController().signal);
  const geometry = calculateModelGeometry({ w: 120, h: 120 }, pack.manifest.logicalSize, pack.manifest.anchor,
    { x: 0, y: 0, scale: 1, facing: 1 })!;
  return {
    session, values, starts, finishTake: () => { if (last) available.delete(last); },
    draw: (frame: Partial<Parameters<CubismSession['draw']>[3]> = {}) => session.draw(geometry, 120, 120, {
      seconds: 0.5, dt: 0.1, look: { x: 0, y: 0 }, mouth: 0, sleep: false, still: false, ...frame,
    }),
  };
}

describe('Cubism renderer', () => {
  it('draws an isolated surface and advances look, lip-sync, reduced motion and actions', async () => {
    const { surface, gl } = canvas();
    const { load, session } = mockRuntime();
    const health = vi.fn();
    const renderer = new CubismRenderer({ load }, health);
    await renderer.init(surface, profile);
    renderer.resize(100, 120, 2);
    const request = new AbortController();
    await renderer.loadPack(pack, request.signal);
    expect(surface.getContext).toHaveBeenCalledWith('webgl2', { alpha: true, premultipliedAlpha: true });
    expect(load).toHaveBeenCalledWith(gl, pack, variant, expect.any(AbortSignal));
    expect(renderer.hasDrawnFrame).toBe(true);
    expect(surface.width).toBe(200);
    expect(surface.height).toBe(240);

    renderer.setLook(2, -0.5);
    renderer.setMouth({ generation: 3, open: 0.7, atMs: 100 });
    renderer.setMouth({ generation: 2, open: 0.9, atMs: 110 });
    renderer.tick(0.125);
    expect(session.draw.mock.lastCall?.[3]).toMatchObject({ look: { x: 1, y: -0.5 }, mouth: 0.7 });
    renderer.tick(0.075);
    expect(session.draw.mock.lastCall?.[3]?.mouth).toBe(0);
    const action = renderer.play({ requestId: 'tap', semanticId: 'tap.head', loop: false, priority: 1, blendMs: 0 });
    renderer.tick(0.20);
    renderer.tick(0.15);
    await expect(action).resolves.toEqual({ requestId: 'tap', status: 'completed' });
    expect(session.play).toHaveBeenCalledWith('tap-head', false);
    expect(session.stopMotions).toHaveBeenCalled();

    const loop = renderer.play({ requestId: 'loop', semanticId: 'tap.head', loop: true, priority: 1, blendMs: 0 });
    renderer.setQuality({ ...profile, reducedMotion: true });
    await expect(loop).resolves.toEqual({ requestId: 'loop', status: 'interrupted' });
    expect(session.draw.mock.lastCall?.[3]).toMatchObject({ still: true, mouth: 0 });

    const loss = new Event('webglcontextlost', { cancelable: true });
    surface.dispatchEvent(loss);
    expect(loss.defaultPrevented).toBe(true);
    expect(health).toHaveBeenCalledWith('context-lost');
    expect(renderer.hasDrawnFrame).toBe(false);
    expect(session.destroy).toHaveBeenCalledTimes(1);
    surface.dispatchEvent(new Event('webglcontextrestored'));
    expect(health).toHaveBeenCalledWith('context-restored');
    renderer.destroy();
    expect(session.destroy).toHaveBeenCalledTimes(1);
  });

  it('plays an authored body hit, suppresses gaze during the drag entrance and restores the idle base', async () => {
    const { surface } = canvas();
    const { load, session } = mockRuntime();
    const interactionPack = { ...pack, manifest: { ...pack.manifest, actions: {
      ...pack.manifest.actions,
      'tap.body': { live2d: 'tap-body' },
      drag: { live2d: 'drag-motion' },
    } } };
    const renderer = new CubismRenderer({ load }, vi.fn());
    await renderer.init(surface, profile);
    renderer.resize(100, 120, 1);
    await renderer.loadPack(interactionPack, new AbortController().signal);
    renderer.setLook(0.7, -0.6);
    renderer.tick(0.125);
    const action = renderer.play({ requestId: 'body', semanticId: 'tap.body', loop: false, priority: 10, blendMs: 0 });
    expect(session.play).toHaveBeenLastCalledWith('tap-body', false);
    renderer.setBaseAction('drag');
    expect(session.play).toHaveBeenLastCalledWith('drag-motion', true);
    await expect(action).resolves.toEqual({ requestId: 'body', status: 'interrupted' });
    renderer.tick(0.125);
    expect(session.draw.mock.lastCall?.[3]).toMatchObject({ look: { x: 0, y: 0 } });
    renderer.setBaseAction('idle');
    expect(session.play).toHaveBeenLastCalledWith('idle', true);
    renderer.destroy();
  });

  it('uses bounded parameter feedback when an authored tap is absent', async () => {
    const { surface } = canvas();
    const { load, session } = mockRuntime();
    session.play.mockReturnValue(1);
    const renderer = new CubismRenderer({ load }, vi.fn());
    await renderer.init(surface, profile);
    renderer.resize(100, 120, 1);
    await renderer.loadPack(pack, new AbortController().signal);
    const action = renderer.play({ requestId: 'tap', semanticId: 'tap.body', loop: false, priority: 10, blendMs: 0 });
    renderer.tick(0.18);
    expect(session.draw.mock.lastCall?.[3]?.tap).toEqual({ area: 'body', strength: 1 });
    renderer.tick(0.20);
    await expect(action).resolves.toEqual({ requestId: 'tap', status: 'completed' });
    expect(session.draw.mock.lastCall?.[3]?.tap).toBeUndefined();
    renderer.setQuality({ ...profile, maxFps: 15 });
    expect(session.play.mock.calls).toEqual([['idle', true]]);
    renderer.destroy();
  });

  it('allows an authored wake to finish even while the underlying activity still says sleep', async () => {
    const { surface } = canvas();
    const { load, session } = mockRuntime();
    const sleepPack = { ...pack, manifest: { ...pack.manifest, actions: {
      ...pack.manifest.actions, sleep: { live2d: 'sleep' }, wake: { live2d: 'wake' },
    } } };
    const renderer = new CubismRenderer({ load }, vi.fn());
    await renderer.init(surface, profile);
    renderer.resize(100, 120, 1);
    await renderer.loadPack(sleepPack, new AbortController().signal);
    const tap = renderer.play({ requestId: 'tap', semanticId: 'tap.head', loop: false, priority: 1, blendMs: 0 });
    renderer.setBaseAction('sleep');
    await expect(tap).resolves.toMatchObject({ status: 'interrupted' });
    renderer.setLook(1, 1);
    renderer.tick(0.1);
    expect(session.draw.mock.lastCall?.[3]).toMatchObject({ sleep: true, look: { x: 0, y: 0 } });
    const wake = renderer.play({ requestId: 'wake', semanticId: 'wake', loop: false, priority: 10, blendMs: 0 });
    renderer.tick(0.1);
    await expect(renderer.play({ requestId: 'low', semanticId: 'tap.head', loop: false, priority: 1, blendMs: 0 }))
      .resolves.toMatchObject({ status: 'interrupted' });
    expect(session.draw.mock.lastCall?.[3]?.sleep).toBe(false);
    renderer.tick(0.25);
    await expect(wake).resolves.toMatchObject({ status: 'completed' });
    expect(session.play).toHaveBeenLastCalledWith('sleep', true);
    expect(session.draw.mock.lastCall?.[3]?.sleep).toBe(true);
    renderer.destroy();
  });

  it('shuffles every idle take, avoids repeats between bags and stops cycling on an override', async () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      const idle = ['a', 'b', 'c', 'd'];
      const { session, starts, finishTake, draw } = await createTestSession({
        idle: idle.map(name => ({ name })), tap: [{ name: 'tap-a' }, { name: 'tap-b' }],
        sleep: [{ name: 'sleep' }],
      });
      expect(session.play('idle', true)).toBe(0.6);
      draw();
      for (let i = 1; i < 8; i++) { finishTake(); draw(); }
      const choices = starts.map(take => take.name);
      expect(choices.slice(0, 4).sort()).toEqual(idle);
      expect(choices.slice(4, 8).sort()).toEqual(idle);
      expect(choices[3]).not.toBe(choices[4]);
      expect(starts.every(take => !take.loop)).toBe(true);

      session.play('tap', false);
      finishTake();
      draw();
      expect(starts).toHaveLength(9);
      session.play('tap', false);
      expect(starts[8]?.name).not.toBe(starts[9]?.name);
      session.play('sleep', true);
      draw();
      expect(starts.at(-1)).toMatchObject({ name: 'sleep', loop: true });
      session.stopMotions();
      draw();
      expect(starts).toHaveLength(11);
      session.destroy();
    } finally { random.mockRestore(); }
  });

  it('skips an unusable take and keeps the remaining single take looping', async () => {
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    try {
      const { session, starts, draw } = await createTestSession({ idle: [
        { name: 'broken', unusable: true }, { name: 'working' },
      ] });
      expect(session.play('idle', true)).toBe(0.6);
      draw();
      expect(starts).toEqual([expect.objectContaining({ name: 'working', loop: true })]);
      session.destroy();
    } finally { random.mockRestore(); }
  });

  it('layers gaze and tap over the keyed pose while preserving authored eyes, breath and mouth', async () => {
    const defaults = {
      ParamAngleX: 0, ParamAngleY: 0, ParamAngleZ: 0, ParamEyeBallX: 0, ParamBodyAngleX: 0,
      ParamMouthForm: 0, ParamBreath: 0.5, ParamEyeLOpen: 1, ParamEyeROpen: 1, ParamMouthOpenY: 0,
    };
    const keyedPose = {
      ParamAngleX: 6, ParamAngleY: 4, ParamEyeBallX: 0.2, ParamBodyAngleX: 1,
      ParamBreath: 0.25, ParamEyeLOpen: 0.4, ParamMouthOpenY: 0.55,
    };
    const { session, values, starts, draw } = await createTestSession({
      idle: [{ name: 'idle', values: keyedPose, curves: Object.keys(keyedPose).map(Id => ({ Target: 'Parameter', Id })) }],
      blink: [{ name: 'blink', values: { ParamEyeLOpen: 0.25, ParamEyeROpen: 0.3 }, curves: [{ Target: 'Model', Id: 'EyeBlink' }] }],
    }, defaults);
    session.play('idle', true);
    expect(starts[0]).toMatchObject({ eyeEffects: ['ParamEyeLOpen', 'ParamEyeROpen'], lipEffects: ['ParamMouthOpenY'] });
    draw({ look: { x: 0.5, y: -0.25 }, tap: { area: 'body', strength: 0.5 } });
    expect(values).toEqual({ ...defaults, ...keyedPose, ParamAngleX: 11, ParamAngleY: 2.25, ParamAngleZ: -2.5,
      ParamEyeBallX: 0.5, ParamBodyAngleX: 4, ParamMouthForm: 0.325 });
    draw({ mouth: 0.2 });
    expect(values).toEqual({ ...defaults, ...keyedPose });
    draw({ mouth: 0.8 });
    expect(values.ParamMouthOpenY).toBe(0.8);
    draw({ sleep: true, look: { x: 1, y: 1 } });
    expect(values).toEqual({ ...defaults, ...keyedPose, ParamEyeROpen: 0 });
    session.stopMotions();
    session.play('blink', false);
    draw();
    expect(values).toMatchObject({ ParamEyeLOpen: 0.25, ParamEyeROpen: 0.3 });
    session.stopMotions();
    draw({ still: true, mouth: 1 });
    expect(values).toEqual(defaults);
    session.destroy();
  });

  it('falls back on Core failure using a separate canvas and preserves character identity', async () => {
    const surfaces = new Map<RenderBackend, HTMLCanvasElement>();
    const state = vi.fn();
    const createRenderer = vi.fn((backend: RenderBackend): VisualRenderer => {
      if (backend === 'cubism-webgl') throw new Error('Core unavailable');
      if (backend === 'pixi-webgl') throw new Error('GPU unavailable');
      return { init: vi.fn(async () => {}), loadPack: vi.fn(async () => {}), activeVariant: fallback,
        activeCharacterId: 'star-singer', hasDrawnFrame: true, setBaseAction: vi.fn(), clearMouth: vi.fn(),
        resize: vi.fn(), setPose: vi.fn(), play: vi.fn(), setExpression: vi.fn(), setMouth: vi.fn(),
        tick: vi.fn(), hitTest: vi.fn(), setQuality: vi.fn(), setPaused: vi.fn(), destroy: vi.fn(),
      };
    });
    const host = new AdaptiveRendererHost({
      createSurface(backend) {
        const { surface } = canvas();
        surfaces.set(backend, surface);
        return { canvas: surface, show: vi.fn(), destroy: vi.fn() };
      },
      createRenderer,
      onState: state,
    });
    host.resize(100, 120, 1);
    await host.loadPack(pack, new AbortController().signal);
    expect(createRenderer.mock.calls.map(([backend]) => backend)).toEqual(['cubism-webgl', 'pixi-webgl', 'canvas2d']);
    expect(new Set(surfaces.values()).size).toBe(3);
    expect(state).toHaveBeenLastCalledWith({ characterId: 'star-singer', stage: 'ready', backend: 'canvas2d', hasFrame: true });
    expect(host.interactive).toBe(true);
    host.destroy();
  });
});
