import type { ResolvedPack } from '../../shared/resolve-character-pack';
import donors from '../asset-packs/jinxi-borrowed.json';
import { readMotionData, type SourceMotionData } from './source-motions';

const options: Readonly<Record<string, { label: string; borrowedFrom: string }>> = Object.fromEntries(
  donors.flatMap(donor => donor.motions.map(motion => [
    donor.characterId + '.' + motion.id, { label: motion.label, borrowedFrom: donor.displayName },
  ])),
);

let pending: Promise<SourceMotionData> | undefined;

/** Both Jinxi outfits use the same body rig. Each playback binds fresh joint instances. */
export async function loadBorrowedMotions(pack: ResolvedPack) {
  if (pack.manifest.characterId !== 'jinxi' || !pack.manifest.actions['gesture.wave']) return undefined;
  const entry = pending ??= readMotionData(async () =>
    (await import('../asset-packs/borrowed-motions/jinxi.motion?url&inline')).default);
  try {
    return { data: await entry, options };
  } catch (error) {
    if (pending === entry) pending = undefined;
    throw error;
  }
}
