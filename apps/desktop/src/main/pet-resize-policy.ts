import { hostScalePercents } from '@pet-desktop/contracts/host-scale';
import type { PetResizeGrip } from '../shared/protocol';
import type { PetScaleDirection } from '../shared/host-settings-ipc';
import { clampBounds, isCursorInBounds } from './window-policy';
import type { Bounds, Point } from './window-policy';

export const petBaseSize = { width: 260, height: 295 } as const;
const minimumScale = hostScalePercents[0] / 100;
const maximumScalePercent = Math.max(...hostScalePercents);
const maximumScale = maximumScalePercent / 100;
const gripExtent = 25;
type Size = Pick<Bounds, 'width' | 'height'>;

function scaleSize(size: Size, factor: number): Size {
  return {
    width: Math.max(1, Math.round(size.width * factor)),
    height: Math.max(1, Math.round(size.height * factor)),
  };
}

export function petSizeAtScale(percent: number, area?: Size): Size {
  const factor = percent / 100;
  return scaleSize(petBaseSize, area ? Math.min(factor, area.width / petBaseSize.width, area.height / petBaseSize.height) : factor);
}

export function petWindowScale(bounds: Size): number {
  return Math.max(1, Math.min(maximumScalePercent, Math.round(100 * Math.min(
    bounds.width / petBaseSize.width, bounds.height / petBaseSize.height,
  ))));
}

export function maximumPetWindowScale(area: Size): number {
  return petWindowScale(petSizeAtScale(maximumScalePercent, area));
}

export function nextPetScalePreset(current: Size, area: Size, direction: PetScaleDirection) {
  const currentScale = petWindowScale(current);
  const appliedScale = (preset: number) => petWindowScale(petSizeAtScale(preset, area));
  return direction === 'increase'
    ? hostScalePercents.find(preset => appliedScale(preset) > currentScale)
    : [...hostScalePercents].reverse().find(preset => appliedScale(preset) < currentScale);
}

export function clampPetBounds(bounds: Bounds, area: Bounds): Bounds {
  const factor = Math.min(1, area.width / bounds.width, area.height / bounds.height);
  return clampBounds({ ...bounds, ...scaleSize(bounds, factor) }, area);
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
