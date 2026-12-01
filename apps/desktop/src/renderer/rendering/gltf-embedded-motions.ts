import { AnimationMixer, LoopOnce, type AnimationAction, type AnimationClip, type Group } from 'three';

/** Authored clips run on the GLB's own rig after the desktop pose is calculated. */
export class EmbeddedMotions {
  readonly clips = new Map<string, AnimationClip>();
  readonly idle: string | undefined;
  private readonly mixer: AnimationMixer;
  private action: AnimationAction | undefined;

  constructor(model: Group, clips: readonly AnimationClip[], idleFits?: () => boolean) {
    this.mixer = new AnimationMixer(model);
    for (const clip of clips) {
      if (clip.tracks.length && Number.isFinite(clip.duration) && clip.duration > 0) {
        this.clips.set('gltf.' + this.clips.size, clip);
      }
    }
    const idle = [...this.clips].filter(([, clip]) =>
      /(?:^|_)idle(?:_(?:loop|0?\d))?$/iu.test(clip.name)
      && !/sleep|lying|sit|down|dead|injur|fight|aim|bedroom|barracksp|_cloth_/iu.test(clip.name));
    idle.sort(([, a], [, b]) => Number(/^c_.+_idle$/iu.test(b.name)) - Number(/^c_.+_idle$/iu.test(a.name)));
    this.idle = idle.find(([id, clip]) => {
      if (!idleFits) return true;
      for (const frame of [0, .15, .35, .55, .75, .95]) {
        this.pose(id, clip.duration * (2 + frame), true);
        const fits = idleFits();
        this.restore();
        if (!fits) return false;
      }
      return true;
    })?.[0];
  }

  restore(): void {
    this.action?.stop();
    this.action = undefined;
  }

  pose(id: string, seconds: number, loop = false): void {
    const clip = this.clips.get(id);
    if (!clip) return;
    const time = loop ? seconds % clip.duration : Math.min(seconds, clip.duration);
    const weight = loop ? Math.min(1, seconds / 0.16) : Math.min(1, time / 0.10, (clip.duration - time) / 0.12);
    if (weight <= 0) return;
    const action = this.mixer.clipAction(clip);
    action.reset().setLoop(LoopOnce, 1).setEffectiveWeight(weight).play();
    action.paused = true;
    action.time = time;
    this.mixer.update(0);
    this.action = action;
  }

  dispose(): void {
    this.restore();
    this.mixer.uncacheRoot(this.mixer.getRoot());
  }
}
