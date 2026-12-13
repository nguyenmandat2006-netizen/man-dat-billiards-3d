import type { Ball, Table } from './physics.ts';

type Position = Pick<Ball, 'x' | 'z'>;

export function cushionProximity(table: Table, cue: Position) {
  const gap = Math.min(table.x - Math.abs(cue.x), table.z - Math.abs(cue.z)) - table.r;
  const t = Math.max(0, Math.min(1, (.18 - gap) / .14));
  return t * t * (3 - 2 * t);
}

export function aimPoint(cue: Position, x: number, z: number, distance: number): Position {
  return { x: cue.x + x * distance, z: cue.z + z * distance };
}

export function cueOpacity(proximity: number, elevation: number, travel: number) {
  const obstruction = Math.max(0, Math.min(1, (elevation - .07) / .43 + travel * .5));
  return 1 - proximity * (.65 + .15 * obstruction);
}
