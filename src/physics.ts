export type Mode = 'eight' | 'nine' | 'libre' | 'three';
export type Shot = { angle: number; power: number; side: number; vertical: number; elevation: number };
export type Ball = { id: number; x: number; z: number; y: number; vx: number; vz: number; vy: number; rx: number; rz: number; spin: number; state: 'table' | 'drop' | 'gone'; pocket?: number };
type Point = { x: number; z: number };
export type PocketWall = { a: Point; b: Point; height: number; jaw: boolean };
export type Pocket = Point & { side: boolean; radius: number; walls: PocketWall[] };
export type Table = { x: number; z: number; r: number; mass: number; pockets: Pocket[]; libre: boolean };
export type Event = { kind: 'ball' | 'rail' | 'pocket' | 'tray' | 'off' | 'zone-exit'; id: number; other?: number; strength: number; surface?: 'jaw' };

export const STEP = 1 / 240;
const G = 9.81;
// World units are metres and kilograms.
export const POOL = {
  length: 2.54, width: 1.27, ballDiameter: .05715, ballMass: .170,
  cornerMouth: .115, sideMouth: .128, cushionNose: .05715 * .635,
  cornerThroatRadius: .065, sideThroatRadius: .067, guardRadius: .108,
  jawHeight: .039, guardHeight: .056, bagDepth: .198,
} as const;
export const carom = (mode: Mode) => mode === 'libre' || mode === 'three';

function pocketAt(sizeX: number, sizeZ: number, sx: number, sz: number): Pocket {
  const side = sx === 0;
  const x = side ? 0 : sx * (sizeX + .009);
  const z = sz * (sizeZ + (side ? .025 : .009));
  const angle = Math.atan2(sz, sx);
  const back = Array.from({ length: 9 }, (_, i) => {
    const a = angle + (i / 8 - .5) * Math.PI * .94;
    return { x: x + POOL.guardRadius * Math.cos(a), z: z + POOL.guardRadius * Math.sin(a) };
  });
  const halfSide = POOL.sideMouth / 2, cornerLeg = POOL.cornerMouth * Math.SQRT1_2;
  const lips = side
    ? [{ x: halfSide, z: sz * sizeZ }, { x: -halfSide, z: sz * sizeZ }]
    : [{ x: sx * (sizeX - cornerLeg), z: sz * sizeZ }, { x: sx * sizeX, z: sz * (sizeZ - cornerLeg) }];
  const first = back[0];
  if (Math.hypot(first.x - lips[0].x, first.z - lips[0].z) > Math.hypot(first.x - lips[1].x, first.z - lips[1].z)) lips.reverse();
  const outline = [lips[0], ...back, lips[1]];
  const walls = outline.slice(1).map((b, i) => {
    const jaw = i === 0 || i === outline.length - 2;
    return { a: outline[i], b, height: jaw ? POOL.jawHeight : POOL.guardHeight, jaw };
  });
  return { x, z, side, radius: side ? POOL.sideThroatRadius : POOL.cornerThroatRadius, walls };
}

export const tableFor = (mode: Mode): Table => {
  const x = carom(mode) ? 1.42 : POOL.length / 2;
  const z = carom(mode) ? x / 2 : POOL.width / 2;
  const pockets = carom(mode) ? [] : [-1, 1].flatMap(sz => [-1, 0, 1].map(sx => pocketAt(x, z, sx, sz)));
  return { x, z, pockets, libre: mode === 'libre', r: carom(mode) ? .03075 : POOL.ballDiameter / 2, mass: carom(mode) ? .21 : POOL.ballMass };
};
export function cornerZone(t: Table, b: Ball) {
  return (t.x - Math.abs(b.x)) / .71 + (t.z - Math.abs(b.z)) / .355 <= 1
    ? (b.x > 0 ? 2 : 0) + (b.z > 0 ? 1 : 0) : -1;
}
export function cushionRanges(t: Table, axis: 'x' | 'z'): [number, number][] {
  if (!t.pockets.length) return [[-t[axis], t[axis]]];
  const edge = t[axis] - POOL.cornerMouth * Math.SQRT1_2;
  const halfSide = POOL.sideMouth / 2;
  return axis === 'x' ? [[-edge, -halfSide], [halfSide, edge]] : [[-edge, edge]];
}
export function makeBall(id: number, x: number, z: number, t: Table): Ball {
  return { id, x, z, y: t.r, vx: 0, vz: 0, vy: 0, rx: 0, rz: 0, spin: 0, state: 'table' };
}
export function rack(mode: Mode): Ball[] {
  const t = tableFor(mode);
  if (carom(mode)) return [
    makeBall(0, -t.x / 2, -.1825, t), makeBall(1, t.x / 2, 0, t), makeBall(2, -t.x / 2, 0, t),
  ];
  const order = mode === 'eight' ? [1, 11, 6, 13, 8, 3, 4, 14, 2, 10, 5, 9, 7, 12, 15] : [1, 2, 7, 6, 9, 3, 8, 4, 5];
  const rows = mode === 'eight' ? [1, 2, 3, 4, 5] : [1, 2, 3, 2, 1];
  const d = 2 * t.r + .0003;
  const balls = [makeBall(0, -t.x / 2, 0, t)];
  let i = 0;
  rows.forEach((n, row) => {
    const rowIndex = mode === 'nine' ? row - 2 : row;
    for (let j = 0; j < n; j++) balls.push(makeBall(order[i++], t.x / 2 + rowIndex * d * Math.sqrt(3) / 2, (j - (n - 1) / 2) * d, t));
  });
  return balls;
}
export function strike(b: Ball, shot: Shot, t: Table) {
  const side = shot.side * .72, height = shot.vertical * .68;
  const depth = Math.sqrt(Math.max(.13, 1 - side ** 2 - height ** 2));
  const tipHeight = height * Math.cos(shot.elevation) - .58 * depth * Math.sin(shot.elevation);
  const offset = Math.hypot(side, tipHeight);
  // The small variation models a patchy chalk grip. Identical inputs have the same outcome in the Worker.
  const chalk = Math.sin(b.x * 127.1 + b.z * 311.7 + shot.angle * 41.4 + shot.power * 87.1);
  const limit = .542 + .027 * chalk - .020 * shot.power;
  const miscue = offset > limit;
  const speed = (.24 + 7.8 * shot.power ** 1.27) * Math.cos(shot.elevation * .65) *
    (1 - .12 * offset ** 2) * (miscue ? .26 : 1);
  const a = shot.angle - side * (.014 + .030 * shot.power) - (miscue ? Math.sign(side) * .18 : 0);
  b.vx = Math.cos(a) * speed;
  b.vz = Math.sin(a) * speed;
  const grip = miscue ? .25 : 1;
  b.rx = b.vx * tipHeight * 2.5 * grip;
  b.rz = b.vz * tipHeight * 2.5 * grip;
  b.spin = side * speed / t.r * 2.5 * grip;
  b.vy = Math.max(0, shot.elevation - .15) * speed * .67 * grip;
  return { miscue, strength: speed * t.mass / .17 };
}

export function fitCue(b: Ball, shot: Shot, t: Table, balls: Ball[]): Shot {
  const x = Math.cos(shot.angle), z = Math.sin(shot.angle);
  const sx = b.x - z * shot.side * t.r * .72, sz = b.z + x * shot.side * t.r * .72;
  const obstacles: { distance: number; height: number }[] = [];
  for (const axis of ['x', 'z'] as const) {
    const along = axis === 'x' ? 'z' : 'x';
    const angle = axis === 'x' ? x : z, cross = axis === 'x' ? z : x;
    const start = axis === 'x' ? sx : sz, other = axis === 'x' ? sz : sx;
    if (Math.abs(angle) < 1e-5) continue;
    for (const [offset, height] of [[0, .045], [.036, .054]]) {
      const distance = (t[axis] + offset + Math.sign(angle) * start) / Math.abs(angle);
      const at = other - distance * cross;
      if (distance > 0 && distance < 1.70 && cushionRanges(t, along).some(([lo, hi]) => at >= lo - .006 && at <= hi + .006)) {
        obstacles.push({ distance, height });
      }
    }
  }
  for (const p of t.pockets) {
    if (Math.hypot(sx - p.x, sz - p.z) > .30) continue;
    for (const { a, b: end, height } of p.walls) {
      const wx = end.x - a.x, wz = end.z - a.z;
      const det = x * wz - z * wx;
      if (Math.abs(det) < 1e-8) continue;
      const dx = sx - a.x, dz = sz - a.z;
      const distance = (dx * wz - dz * wx) / det;
      const fraction = (x * dz - z * dx) / det;
      if (distance > 0 && fraction >= 0 && fraction <= 1) obstacles.push({ distance, height: height + .007 });
    }
  }
  const minimum = (vertical: number) => {
    const y = t.r * (1 + vertical * .68);
    const tip = t.r * Math.sqrt(Math.max(.13, 1 - (shot.side * .72) ** 2 - (vertical * .68) ** 2));
    return obstacles.reduce((angle, o) => Math.max(angle, Math.atan2(o.height - y, Math.max(.004, o.distance - tip))), 0);
  };
  let vertical = shot.vertical;
  const preferred = Math.max(shot.elevation, .24);
  if (minimum(vertical) > preferred && obstacles.some(o => o.distance < .16)) {
    let low = vertical, high = .93;
    for (let i = 0; i < 8; i++) {
      const mid = (low + high) / 2;
      if (minimum(mid) > preferred) low = mid; else high = mid;
    }
    vertical = high;
  }
  const y = t.r * (1 + vertical * .68);
  let elevation = Math.max(shot.elevation, minimum(vertical));
  for (const other of balls) {
    if (b === other || other.state !== 'table') continue;
    const dx = sx - other.x, dz = sz - other.z;
    const d = dx * x + dz * z;
    if (d < t.r || d > 1.45 || Math.abs(dx * z - dz * x) > t.r + .010) continue;
    elevation = Math.max(elevation, Math.atan2(other.y + t.r + .010 - y, d - t.r * .55));
  }
  return { ...shot, vertical, elevation };
}

function bounce(b: Ball, nx: number, nz: number, t: Table, emit: (e: Event) => void, restitution = .90, jaw = false) {
  const normal = b.vx * nx + b.vz * nz;
  if (normal >= 0) return;
  const tangent = -b.vx * nz + b.vz * nx;
  const slip = b.spin * t.r + tangent;
  const incidence = -normal / Math.max(.001, Math.hypot(normal, tangent));
  const restitutionAtImpact = Math.max(.34, restitution - .13 * Math.min(1, -normal / 7) -
    .045 * (1 - incidence) - .036 * Math.min(1, Math.abs(slip) / 3));
  const impulse = -normal * (1 + restitutionAtImpact);
  const cap = impulse * (jaw ? .20 : .145);
  const transfer = Math.max(-cap, Math.min(cap, -slip / 3.5));
  b.vx += impulse * nx - transfer * nz;
  b.vz += impulse * nz + transfer * nx;
  b.spin += 2.5 * transfer / t.r;
  emit({ kind: 'rail', id: b.id, strength: impulse * t.mass / .32, surface: jaw ? 'jaw' : undefined });
}

function enterCircle(x: number, z: number, dx: number, dz: number, radius: number) {
  const c = x * x + z * z - radius * radius;
  if (c <= 0) return 0;
  const a = dx * dx + dz * dz, b = x * dx + z * dz;
  const discriminant = b * b - a * c;
  if (b >= 0 || discriminant < 0) return Infinity;
  return c / (-b + Math.sqrt(discriminant));
}

function pocketContact(b: Ball, t: Table, x: number, z: number, emit: (e: Event) => void) {
  const dx = b.x - x, dz = b.z - z;
  let hitTime = Infinity, normalX = 0, normalZ = 0, rebound = .83;
  for (let i = 0; i < t.pockets.length; i++) {
    const p = t.pockets[i];
    if (Math.abs(x - p.x) > .23 || Math.abs(z - p.z) > .23) continue;
    for (const wall of p.walls) {
      if (b.y - t.r > wall.height) continue;
      const { a, b: end } = wall;
      const wx = end.x - a.x, wz = end.z - a.z, length = Math.hypot(wx, wz);
      const nx = -wz / length, nz = wx / length;
      const from = (x - a.x) * nx + (z - a.z) * nz;
      const normalSpeed = dx * nx + dz * nz;
      if (normalSpeed < -1e-9 && from >= -.003) {
        const time = Math.max(0, (t.r - from) / normalSpeed);
        const projection = ((x + time * dx - a.x) * wx + (z + time * dz - a.z) * wz) / length;
        if (time < hitTime && time <= 1 && projection >= 0 && projection <= length) {
          hitTime = time; normalX = nx; normalZ = nz; rebound = wall.jaw ? .80 : .47;
        }
      }
      for (const e of [a, end]) {
        const time = enterCircle(x - e.x, z - e.z, dx, dz, t.r);
        if (time >= hitTime || time > 1) continue;
        const px = x + dx * time - e.x, pz = z + dz * time - e.z;
        const d = Math.hypot(px, pz);
        if (d < 1e-8 || px * dx + pz * dz >= 0) continue;
        hitTime = time; normalX = px / d; normalZ = pz / d; rebound = wall.jaw ? .80 : .47;
      }
    }
  }
  if (hitTime <= 1) {
    b.x = x + hitTime * dx + normalX * .0002;
    b.z = z + hitTime * dz + normalZ * .0002;
    bounce(b, normalX, normalZ, t, emit, rebound, true);
  }
}

function walls(b: Ball, t: Table, x: number, z: number, emit: (e: Event) => void) {
  if (t.pockets.length && (Math.abs(x) > t.x - .24 || Math.abs(z) > t.z - .24)) {
    pocketContact(b, t, x, z, emit);
    if (b.state === 'drop') return;
  }
  if (b.y < t.r + .045) {
    for (const axis of ['x', 'z'] as const) {
      const along = axis === 'x' ? 'z' : 'x';
      const sign = Math.sign(b[axis]);
      const wall = t[axis] * sign;
      if (Math.abs(b[axis]) < t[axis] - t.r || Math.abs(b[axis]) > t[axis] + .055) continue;
      const c = b[along];
      const intervals = cushionRanges(t, along);
      for (const [lo, hi] of intervals) {
        if (c >= lo && c <= hi) {
          b[axis] = wall - sign * t.r;
          bounce(b, axis === 'x' ? -sign : 0, axis === 'z' ? -sign : 0, t, emit);
          break;
        }
        const end = c < lo ? lo : hi;
        const dn = b[axis] - wall;
        const dc = c - end;
        const d = Math.hypot(dn, dc);
        if (d >= t.r || d < 1e-8) continue;
        const n = dn / d, s = dc / d;
        b[axis] += n * (t.r - d);
        b[along] += s * (t.r - d);
        bounce(b, axis === 'x' ? n : s, axis === 'z' ? n : s, t, emit);
      }
    }
  }
  if (Math.abs(b.x) > t.x + .15 || Math.abs(b.z) > t.z + .15) {
    b.state = 'drop';
    b.vy = -.25;
    emit({ kind: 'off', id: b.id, strength: 1 });
  }
}

export function pocketThroat(p: Pocket, x: number, z: number) {
  const forward = (x * (p.side ? 0 : Math.sign(p.x)) + z * Math.sign(p.z)) * (p.side ? 1 : Math.SQRT1_2);
  const blend = Math.max(0, Math.min(1, (forward + .30) / .87));
  if (!blend) return p.radius;
  for (const { a, b } of p.walls) {
    const dx = b.x - a.x, dz = b.z - a.z;
    const cross = x * dz - z * dx;
    if (Math.abs(cross) < 1e-9) continue;
    const ox = a.x - p.x, oz = a.z - p.z;
    const along = (ox * z - oz * x) / cross;
    const ray = (ox * dz - oz * dx) / cross;
    if (along >= -1e-9 && along <= 1 + 1e-9 && ray > 0) {
      return p.radius + (ray - p.radius) * blend * blend * (3 - 2 * blend);
    }
  }
  return p.radius;
}

function opening(b: Ball, t: Table) {
  if (Math.abs(b.z) < t.z - .075) return -1;
  return t.pockets.findIndex(p => {
    const x = b.x - p.x, z = b.z - p.z, d = Math.hypot(x, z);
    if (d < p.radius - .006) return true;
    if (d > .112) return false;
    const throat = pocketThroat(p, x / d, z / d);
    return throat > p.radius && d < throat;
  });
}

function drop(b: Ball, t: Table, emit: (e: Event) => void, dt: number) {
  b.vy -= G * dt;
  b.y += b.vy * dt;
  b.x += b.vx * dt; b.z += b.vz * dt;
  const p = b.pocket === undefined ? undefined : t.pockets[b.pocket];
  if (p) {
    // Rounded liner constrains the falling sphere by contact only.
    const x = b.x - p.x, z = b.z - p.z, d = Math.hypot(x, z);
    const throat = d > 0 ? pocketThroat(p, x / d, z / d) : p.radius;
    const max = throat - t.r * Math.min(1, Math.max(.26, (t.r - b.y) / t.r));
    if (d > max) {
      const nx = x / d, nz = z / d, normal = b.vx * nx + b.vz * nz;
      b.x = p.x + nx * max; b.z = p.z + nz * max;
      if (normal > 0) { b.vx -= 1.24 * normal * nx; b.vz -= 1.24 * normal * nz; }
    }
    if (b.y < -.135) {
      emit({ kind: 'tray', id: b.id, other: b.pocket, strength: -b.vy });
      b.state = 'gone';
    }
  } else if (b.y < -.19) b.state = 'gone';
}

let previous = new Float64Array(16 * 3);

export function step(balls: Ball[], t: Table, emit: (e: Event) => void, dt = STEP) {
  let fastest = 0;
  for (const b of balls) if (b.state === 'table') fastest = Math.max(fastest, b.vx ** 2 + b.vz ** 2 + b.vy ** 2);
  const slices = Math.max(1, Math.ceil(Math.sqrt(fastest) * dt / (t.r * .58)));
  if (previous.length < balls.length * 3) previous = new Float64Array(balls.length * 3);
  for (let slice = 0; slice < slices; slice++) advanceSlice(balls, t, emit, dt / slices);
}

function advanceSlice(balls: Ball[], t: Table, emit: (e: Event) => void, dt: number) {
  for (let i = 0; i < balls.length; i++) {
    const b = balls[i];
    previous[3 * i] = b.x; previous[3 * i + 1] = b.y; previous[3 * i + 2] = b.z;
    if (b.state === 'gone') continue;
    if (b.state === 'drop') {
      drop(b, t, emit, dt);
      continue;
    }
    const overOpening = opening(b, t) >= 0;
    const airborne = b.y > t.r || b.vy > 0;
    if (airborne || overOpening) {
      b.y += b.vy * dt - .5 * G * dt * dt;
      b.vy -= G * dt;
    } else {
      const sx = b.vx - b.rx, sz = b.vz - b.rz;
      const slip = Math.hypot(sx, sz);
      const speed = Math.hypot(b.vx, b.vz);
      if (slip > .0003) {
        const f = Math.min((t.pockets.length ? .195 : .18) * G * dt, slip / 3.5) / slip;
        b.vx -= sx * f; b.vz -= sz * f;
        b.rx += 2.5 * sx * f; b.rz += 2.5 * sz * f;
      } else if (speed > .0012) {
        const stopAccel = t.pockets.length ? .113 : .094;
        const f = 1 - Math.min(1, (stopAccel + speed * .037) * dt / speed);
        b.vx *= f; b.vz *= f; b.rx = b.vx; b.rz = b.vz;
      } else {
        b.vx = b.vz = b.rx = b.rz = 0;
      }
      b.spin = Math.sign(b.spin) * Math.max(0, Math.abs(b.spin) * Math.exp(-1.4 * dt) - 15 * dt);
    }
    const zone = t.libre ? cornerZone(t, b) : -1;
    const { x, z } = b;
    b.x += b.vx * dt; b.z += b.vz * dt;
    if (b.vx || b.vz || airborne) walls(b, t, x, z, emit);
    if (b.state !== 'table') continue;
    const pocket = opening(b, t);
    if (pocket >= 0 && b.y < t.r - .006) {
      b.state = 'drop';
      b.pocket = pocket;
      emit({ kind: 'pocket', id: b.id, other: pocket, strength: Math.hypot(b.vx * .26, b.vz * .26, b.vy) });
      continue;
    }
    if (pocket < 0 && b.y <= t.r) {
      if (b.vy < -.45 && airborne) {
        b.vy *= -.24;
        b.vx *= .95; b.vz *= .95;
      } else b.vy = 0;
      b.y = t.r;
    }
    if (zone >= 0 && cornerZone(t, b) !== zone) emit({ kind: 'zone-exit', id: b.id, other: zone, strength: 0 });
  }
  const diameter = 2 * t.r;
  for (let i = 0; i < balls.length; i++) {
    const a = balls[i];
    if (a.state !== 'table') continue;
    for (let j = i + 1; j < balls.length; j++) {
      const b = balls[j];
      if (b.state !== 'table') continue;
      let dx = b.x - a.x, dz = b.z - a.z, dy = b.y - a.y;
      // A short swept check catches glancing touches that begin and end outside the contact sphere.
      const limit = diameter * 1.58;
      if (Math.abs(dx) > limit || Math.abs(dy) > limit || Math.abs(dz) > limit) continue;
      let d2 = dx * dx + dz * dz + dy * dy;
      if (d2 >= diameter * diameter) {
        const ax = previous[3 * i], ay = previous[3 * i + 1], az = previous[3 * i + 2];
        const bx = previous[3 * j], by = previous[3 * j + 1], bz = previous[3 * j + 2];
        const x = bx - ax, y = by - ay, z = bz - az;
        const vx = dx - x, vy = dy - y, vz = dz - z;
        const dot = x * vx + y * vy + z * vz;
        const speed2 = vx * vx + vy * vy + vz * vz;
        if (dot >= 0 || speed2 < 1e-12) continue;
        const c = x * x + y * y + z * z - diameter * diameter;
        const discriminant = dot * dot - speed2 * c;
        if (c < 0 || discriminant < 0) continue;
        const fraction = c / (-dot + Math.sqrt(discriminant));
        if (fraction >= 1) continue;
        a.x = ax + (a.x - ax) * fraction; a.y = ay + (a.y - ay) * fraction; a.z = az + (a.z - az) * fraction;
        b.x = bx + (b.x - bx) * fraction; b.y = by + (b.y - by) * fraction; b.z = bz + (b.z - bz) * fraction;
        dx = b.x - a.x; dy = b.y - a.y; dz = b.z - a.z;
        d2 = dx * dx + dy * dy + dz * dz;
      }
      if (d2 < 1e-14) continue;
      const d = Math.sqrt(d2);
      const nx = dx / d, nz = dz / d, ny = dy / d;
      const sep = Math.max(0, diameter - d) / 2;
      a.x -= nx * sep; a.z -= nz * sep;
      b.x += nx * sep; b.z += nz * sep;
      a.y = Math.max(t.r, a.y - ny * sep);
      b.y = Math.max(t.r, b.y + ny * sep);
      const approach = (a.vx - b.vx) * nx + (a.vz - b.vz) * nz + (a.vy - b.vy) * ny;
      if (approach <= .001) continue;
      const impulse = t.mass * approach * (1 + (.979 - .017 * Math.min(1, approach / 7))) / 2;
      const dv = impulse / t.mass;
      const tangent = -(a.vx - b.vx) * nz + (a.vz - b.vz) * nx - (a.spin + b.spin) * t.r;
      const drag = Math.max(-.065 * dv, Math.min(.065 * dv, tangent / 7));
      a.vx -= nx * dv; a.vz -= nz * dv; a.vy -= ny * dv;
      b.vx += nx * dv; b.vz += nz * dv; b.vy += ny * dv;
      a.vx += nz * drag; a.vz -= nx * drag;
      b.vx -= nz * drag; b.vz += nx * drag;
      a.spin += 2.5 * drag / t.r;
      b.spin += 2.5 * drag / t.r;
      previous[3 * i] = a.x; previous[3 * i + 1] = a.y; previous[3 * i + 2] = a.z;
      previous[3 * j] = b.x; previous[3 * j + 1] = b.y; previous[3 * j + 2] = b.z;
      emit({ kind: 'ball', id: a.id, other: b.id, strength: impulse / .17 });
    }
  }
}
export const moving = (balls: Ball[], t: Table) => balls.some(b => b.state === 'drop' ||
  (b.state === 'table' && (b.vx !== 0 || b.vz !== 0 || Math.abs(b.rx) > .006 || Math.abs(b.rz) > .006 ||
    Math.abs(b.spin) > .6 || Math.abs(b.y - t.r) > .00001 || b.vy !== 0)));
export const active = (balls: Ball[]) => balls.filter(b => b.state === 'table');
export function canPlace(balls: Ball[], t: Table, id: number, x: number, z: number, kitchen = false) {
  return Math.abs(x) < t.x - t.r && Math.abs(z) < t.z - t.r &&
    (!kitchen || x <= -t.x / 2 + .00001) &&
    !t.pockets.some(p => Math.hypot(p.x - x, p.z - z) < p.radius + t.r) &&
    active(balls).every(b => b.id === id || Math.hypot(b.x - x, b.z - z) >= t.r * 2 + .001);
}
export function place(balls: Ball[], t: Table, id: number, x: number, z: number, kitchen = false) {
  const b = balls.find(item => item.id === id);
  if (!b || !canPlace(balls, t, id, x, z, kitchen)) return false;
  Object.assign(b, makeBall(id, x, z, t), { pocket: undefined });
  return true;
}
export function spot(balls: Ball[], t: Table, id: number, x: number, z: number, kitchen = false) {
  if (place(balls, t, id, x, z, kitchen)) return;
  for (let i = 1; i < 40; i++) {
    for (const sign of [1, -1]) {
      if (place(balls, t, id, x + sign * i * t.r, z, kitchen)) return;
    }
  }
  for (let ix = -19; ix <= 19; ix++) for (let iz = -8; iz <= 8; iz++) {
    if (place(balls, t, id, ix * t.x / 20, iz * t.z / 9, kitchen)) return;
  }
}
