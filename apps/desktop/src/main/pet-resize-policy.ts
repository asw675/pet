import { hostScalePercents } from '../shared/host-settings-ipc';
import type { PetResizeGrip } from '../shared/protocol';
import { isCursorInBounds } from './window-policy';
import type { Bounds, Point } from './window-policy';

export const petBaseSize = { width: 260, height: 295 } as const;
const minimumScale = hostScalePercents[0] / 100;
const maximumScale = hostScalePercents[hostScalePercents.length - 1]! / 100;
const gripExtent = 25;

export function petSizeAtScale(percent: number): Pick<Bounds, 'width' | 'height'> {
  return { width: Math.max(1, Math.round(petBaseSize.width * percent / 100)),
    height: Math.max(1, Math.round(petBaseSize.height * percent / 100)) };
}

export function petWindowScale(bounds: Pick<Bounds, 'width' | 'height'>): number {
  return Math.max(1, Math.min(maximumScale * 100, Math.round(100 * Math.min(
    bounds.width / petBaseSize.width, bounds.height / petBaseSize.height,
  ))));
}

export function isCursorInResizeGrip(cursor: Point, bounds: Bounds, grip: PetResizeGrip): boolean {
  if (!isCursorInBounds(cursor, bounds)) return false;
  const dx = grip.endsWith('w') ? cursor.x - bounds.x : bounds.x + bounds.width - cursor.x;
  const dy = grip.startsWith('n') ? cursor.y - bounds.y : bounds.y + bounds.height - cursor.y;
  return dx <= gripExtent && dy <= gripExtent;
}

/** Project the cursor onto the model's resize diagonal, keeping its opposite corner fixed. */
export function resizePetBounds(start: Bounds, origin: Point, cursor: Point, area: Bounds, grip: PetResizeGrip): Bounds {
  if (cursor.x === origin.x && cursor.y === origin.y) return start;
  const west = grip.endsWith('w'), north = grip.startsWith('n');
  const anchorX = west ? start.x + start.width : start.x;
  const anchorY = north ? start.y + start.height : start.y;
  const availableWidth = west ? anchorX - area.x : area.x + area.width - anchorX;
  const availableHeight = north ? anchorY - area.y : area.y + area.height - anchorY;
  const { width, height } = petBaseSize;
  const maximum = Math.min(maximumScale, availableWidth / width, availableHeight / height);
  if (maximum <= 0) return start;
  const base = Math.min(start.width / width, start.height / height);
  const dx = (cursor.x - origin.x) * (west ? -1 : 1);
  const dy = (cursor.y - origin.y) * (north ? -1 : 1);
  const delta = (dx * width + dy * height) / (width * width + height * height);
  const scale = Math.min(maximum, Math.max(Math.min(minimumScale, maximum), base + delta));
  const size = petSizeAtScale(scale * 100);
  return { ...size, x: west ? anchorX - size.width : anchorX, y: north ? anchorY - size.height : anchorY };
}
