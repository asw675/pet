import { describe, expect, it } from 'vitest';
import { isCursorInResizeGrip, petWindowScale, resizePetBounds } from '../src/main/pet-resize-policy';

const workArea = { x: -1920, y: -60, width: 1920, height: 1080 };
const initial = { x: -1100, y: 310, width: 260, height: 295 };

describe('proportional desktop pet resize', () => {
  it.each([
    { grip: 'nw', x: initial.x + 5, y: initial.y + 5, dx: -1, dy: -1 },
    { grip: 'ne', x: initial.x + initial.width - 5, y: initial.y + 5, dx: 1, dy: -1 },
    { grip: 'sw', x: initial.x + 5, y: initial.y + initial.height - 5, dx: -1, dy: 1 },
    { grip: 'se', x: initial.x + initial.width - 5, y: initial.y + initial.height - 5, dx: 1, dy: 1 },
  ] as const)('fixes the opposite corner and preserves the model ratio for $grip', ({ grip, x, y, dx, dy }) => {
    const cursor = { x, y };
    expect(isCursorInResizeGrip(cursor, initial, grip)).toBe(true);
    expect(isCursorInResizeGrip({ x: initial.x + 100, y }, initial, grip)).toBe(false);
    const larger = resizePetBounds(initial, cursor, { x: x + dx * 52, y: y + dy * 59 }, workArea, grip);
    expect(larger).toEqual({
      x: dx < 0 ? initial.x - 52 : initial.x, y: dy < 0 ? initial.y - 59 : initial.y, width: 312, height: 354,
    });
    expect(petWindowScale(larger)).toBe(120);
  });

  it('limits shrinking and growing while fitting the work area', () => {
    const cursor = { x: initial.x + initial.width - 5, y: initial.y + initial.height - 5 };
    expect(resizePetBounds(initial, cursor, { x: cursor.x - 900, y: cursor.y - 900 }, workArea, 'se'))
      .toEqual({ x: initial.x, y: initial.y, width: 130, height: 148 });
    expect(resizePetBounds(initial, cursor, { x: cursor.x + 900, y: cursor.y + 900 }, workArea, 'se'))
      .toEqual({ x: initial.x, y: initial.y, width: 520, height: 590 });
    const nearEdge = { ...initial, x: -300 };
    const corner = { x: -45, y: cursor.y };
    expect(resizePetBounds(nearEdge, corner, { x: 500, y: cursor.y + 900 }, workArea, 'se'))
      .toEqual({ x: -300, y: initial.y, width: 300, height: 340 });
  });
});
