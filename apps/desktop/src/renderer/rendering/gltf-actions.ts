import type { CharacterPackManifest } from '@pet-desktop/contracts';
import { ActionController, type AnimationClip } from './action-controller';
import type { SourceMotionOption } from './adaptive-renderer-host';
import type { SourceMotionPlayer } from './source-motions';

/** Explicitly enabled by a model pack. The ID is the menu request and the name
 * is the clip played on the model's own rig. */
export const desktopGestures = [
  { id: 'gesture.wave', name: 'wave', label: '挥手' },
  { id: 'gesture.nod', name: 'nod', label: '点头' },
  { id: 'gesture.look-around', name: 'look-around', label: '左右张望' },
  { id: 'gesture.bow', name: 'bow', label: '鞠躬' },
  { id: 'gesture.walk', name: 'walk', label: '原地踏步' },
  { id: 'gesture.wake', name: 'wake', label: '伸懒腰' },
] as const;

export const motionLengths: Readonly<Record<string, number>> = {
  idle: 4100, walk: 1200, drag: 1900, sleep: 3200, happy: 1200, celebrate: 1300,
  talk: 1000, eat: 1000, wake: 1050, 'tap.head': 580, 'tap.body': 700,
  wave: 2300, nod: 1400, 'look-around': 2600, bow: 2200,
};
const motionClips: Readonly<Record<string, AnimationClip>> = Object.fromEntries(
  Object.entries(motionLengths).map(([key, durationMs]) => [key, { frames: [{ durationMs }] }]));

interface BorrowedMotionLibrary {
  player: SourceMotionPlayer;
  options: Readonly<Record<string, { label: string; borrowedFrom: string }>>;
}

export function createGltfActions(manifestActions: CharacterPackManifest['actions'], variantId: string,
  source?: SourceMotionPlayer, borrowed?: BorrowedMotionLibrary) {
  const actions: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [semantic, variants] of Object.entries(manifestActions)) {
    const clip = variants[variantId];
    if (clip && Object.hasOwn(motionClips, clip)) actions[semantic] = clip;
  }
  actions.idle ??= 'idle';
  actions.wake ??= 'wake';
  const clips = { ...motionClips };
  const menuMotions: SourceMotionOption[] = [];
  if (source) {
    for (const [id, motion] of source.motions) {
      clips[id] = { frames: [{ durationMs: Math.ceil(motion.duration * 1000) }] };
      actions[id] = id;
      const bodyClips = motion.faceOnly ? [] : motion.parts.flatMap(part => part.clips);
      const mainClip = bodyClips.find(name => /[-_]loop$/iu.test(name)) ?? bodyClips[0];
      const clipName = mainClip?.toLowerCase().replace(/[-_](start|loop|end)$/u, '');
      menuMotions.push(clipName && clipName !== motion.name ? { id, name: motion.name, clipName } : { id, name: motion.name });
    }
    for (const key of Object.keys(actions)) actions[key] = source.motionFor(key) ?? actions[key]!;
  }
  if (!menuMotions.length) menuMotions.push(...desktopGestures.filter(({ id, name }) => actions[id] === name));
  if (borrowed) {
    for (const motion of borrowed.player.motions.values()) {
      const info = borrowed.options[motion.name];
      if (!info || motion.faceOnly) continue;
      const id = 'borrowed.' + motion.name;
      clips[id] = { frames: [{ durationMs: Math.ceil(motion.duration * 1000) }] };
      actions[id] = id;
      menuMotions.push({ id, name: motion.name, ...info });
    }
  }
  return { actions: new ActionController(clips, actions), menuMotions };
}
