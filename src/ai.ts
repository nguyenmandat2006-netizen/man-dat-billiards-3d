import { active, canPlace, carom, fitCue, moving, place, STEP, step, strike, tableFor, type Ball, type Event, type Shot, type Table } from './physics.ts';
import { applyOutcome, automaticCall, cueId, judge, targets, type Call, type RuleState } from './rules.ts';

export type Search = { state: RuleState; balls: Ball[]; level: number };
export type Plan = { shot: Shot; called: Call; position?: { x: number; z: number }; returnPush?: boolean };
type Candidate = Plan & { score: number; after?: Ball[]; next?: RuleState };
const budgets = [17, 48, 105, 205, 340];
const aim = (x: number, z: number, from: Ball) => Math.atan2(z - from.z, x - from.x);

function simulate(balls: Ball[], t: Table, who: number, shot: Shot) {
  const after = balls.map(b => ({ ...b }));
  const events: Event[] = [];
  const cue = after.find(b => b.id === who)!;
  let first: number | undefined, cushions = 0, gap = Infinity;
  const single = after.find(b => b.id !== who);
  strike(cue, fitCue(cue, shot, t, after), t);
  for (let i = 0; i < 5800; i++) {
    step(after, t, event => {
      if (event.kind === 'tray') return;
      events.push(event);
      if (event.kind === 'rail' && event.id === who) cushions++;
      if (first === undefined && event.kind === 'ball' && (event.id === who || event.other === who)) {
        first = event.id === who ? event.other : event.id;
      }
    }, STEP);
    if (!t.pockets.length && first !== undefined && (t.libre || cushions >= 3) && i % 6 === 0) {
      const second = single?.id === first ? after.find(b => b.id !== who && b.id !== first) : single;
      if (second) gap = Math.min(gap, Math.hypot(cue.x - second.x, cue.z - second.z));
    }
    if (!moving(after, t)) break;
  }
  return { after, events, gap };
}

function visibility(balls: Ball[], s: RuleState, t: Table) {
  const live = active(balls);
  const cue = live.find(b => b.id === cueId(s));
  if (!cue) return 0;
  const allowed = targets(s, balls);
  let best = 0;
  for (const b of live) {
    if (!allowed.includes(b.id)) continue;
    const dx = b.x - cue.x, dz = b.z - cue.z, r2 = dx * dx + dz * dz;
    if (live.some(o => {
      if (o === b || o === cue) return false;
      const x = o.x - cue.x, z = o.z - cue.z;
      const u = (dx * x + dz * z) / r2;
      return u > 0 && u < 1 && Math.hypot(x - dx * u, z - dz * u) < 2 * t.r;
    })) continue;
    const pocketDistance = t.pockets.length ? Math.min(...t.pockets.map(p => Math.hypot(p.x - b.x, p.z - b.z))) : 0;
    best = Math.max(best, 1 / (.4 + Math.sqrt(r2) + pocketDistance * .75));
  }
  return best;
}

function options(balls: Ball[], state: RuleState, t: Table, level: number, limit: number): Plan[] {
  const id = cueId(state);
  const cue = balls.find(b => b.id === id)!;
  const allowed = targets(state, balls);
  const legal = active(balls).filter(b => allowed.includes(b.id) && (!carom(state.mode) || !state.opening || b.id === 1));
  const isCarom = carom(state.mode);
  const mustCall = state.mode === 'eight' && !state.opening && allowed.includes(8);
  const plans: Plan[] = [];
  const add = (angle: number, power: number, called: Call = null, side = 0, vertical = 0) =>
    plans.push({ shot: { angle, power, side, vertical, elevation: .015 }, called });
  if (state.opening && !isCarom) {
    for (const b of legal.slice(0, 2)) {
      for (const p of [.91, .72, .99, .83]) for (const d of [0, .015, -.018, .028]) add(aim(b.x, b.z, cue) + d, p);
    }
  }
  if (!isCarom) {
    for (const b of legal) {
      const ordered = t.pockets.map((p, i) => ({ ...p, i, d: Math.hypot(p.x - b.x, p.z - b.z) })).sort((a, b) => a.d - b.d);
      for (const p of ordered) {
        const dx = (p.x - b.x) / p.d, dz = (p.z - b.z) / p.d;
        const gx = b.x - 2 * t.r * dx, gz = b.z - 2 * t.r * dz;
        const dist = Math.hypot(gx - cue.x, gz - cue.z);
        if ((gx - cue.x) * dx + (gz - cue.z) * dz <= .06 * dist) continue;
        const angle = aim(gx, gz, cue);
        const pwr = Math.min(.87, .28 + .23 * (dist + p.d));
        const call = state.mode === 'eight' ? { ball: b.id, pocket: p.i } : null;
        add(angle, pwr, call);
        add(angle, Math.min(.95, pwr + .15), call, 0, level > 1 ? .45 : 0);
        if (level > 1) {
          add(angle, pwr, call, 0, -.52);
          for (const sign of [-1, 1]) {
            const mirror = 2 * sign * (t.z - t.r) - p.z;
            const len = Math.hypot(p.x - b.x, mirror - b.z);
            add(aim(b.x - 2 * t.r * (p.x - b.x) / len, b.z - 2 * t.r * (mirror - b.z) / len, cue),
              Math.min(.93, pwr + .2), call);
          }
        }
      }
    }
  }
  const directed = [...plans];
  if (directed.length > limit * .68) {
    const spacing = directed.length / Math.floor(limit * .68);
    plans.splice(0, plans.length, ...Array.from({ length: Math.floor(limit * .68) }, (_, i) => directed[Math.floor(i * spacing)]));
  }
  if (plans.length >= limit) return plans.slice(0, limit);
  for (const b of legal) {
    const a = aim(b.x, b.z, cue);
    const half = Math.asin(Math.min(.99, 2 * t.r / Math.hypot(b.x - cue.x, b.z - cue.z)));
    const call = mustCall ? { ball: 8, pocket: 1 } : null;
    for (const f of [0, -.57, .57, -.9, .9]) add(a + f * half, isCarom ? .5 : .39, call, 0, isCarom ? .6 : 0);
    if (isCarom && level >= 2) {
      for (const f of [-.96, -.80, -.36, .36, .80, .96]) {
        for (const p of t.libre ? [.32, .53, .74] : [.61, .79, .94]) {
          add(a + f * half, p);
          add(a + f * half + Math.sign(f) * .018 * p, p, null, Math.sign(f) * .62, .4);
        }
      }
    }
    if (level > 0) {
      for (const sign of [-1, 1]) for (const p of [.57, .78]) {
        add(aim(b.x, 2 * sign * (t.z - t.r) - b.z, cue), p, call);
        add(aim(2 * sign * (t.x - t.r) - b.x, b.z, cue), p, call);
      }
    }
  }
  const base = plans.slice();
  while (plans.length < limit) {
    const b = legal[plans.length % legal.length];
    const other = base[plans.length % base.length];
    const ratio = Math.random();
    const angle = other && ratio < .71 ? other.shot.angle + (Math.random() - .5) * (isCarom ? .25 : .10) :
      b && ratio < .95 ? aim(b.x, b.z, cue) + (Math.random() - .5) * .8 : Math.random() * 2 * Math.PI;
    add(angle, .22 + Math.random() * .77, mustCall ? other?.called ?? { ball: 8, pocket: plans.length % 6 } : null,
      level > 1 ? (Math.random() - .5) * 1.35 : 0, level > 0 ? (Math.random() - .5) * 1.45 : 0);
  }
  return plans.slice(0, limit);
}

function rate(p: Plan, balls: Ball[], s: RuleState, t: Table, level: number): Candidate {
  const id = cueId(s);
  const { after, events, gap } = simulate(balls, t, id, p.shot);
  const called = p.called ?? automaticCall(s, balls, t, p.shot);
  const out = judge(s, balls, events, called, false, after);
  const next = out.next;
  let score = next.winner === s.turn ? 100 : next.winner !== null ? -100 : 0;
  if (out.foul) score -= 15;
  if (next.turn === s.turn) score += 11;
  score += out.point * 15;
  if (carom(s.mode)) {
    const landed = active(after);
    const c = landed.find(b => b.id === id);
    const objects = landed.filter(b => b.id !== id);
    if (c && objects.length === 2) {
      const spread = Math.max(...objects.map(b => Math.hypot(c.x - b.x, c.z - b.z)));
      if (s.mode === 'libre' && next.turn === s.turn) score += 3 / (.18 + spread);
      if (next.turn !== s.turn && level >= 2) score += Math.min(2, spread);
    }
    if (level >= 2 && !out.foul && out.point === 0) score += 1.5 / (.19 + gap);
  } else {
    const allowed = targets(s, balls);
    score += events.filter(e => e.kind === 'pocket' && allowed.includes(e.id) && e.id !== 8).length * 2;
    if (level >= 1 && !out.foul) score += (next.turn === s.turn ? 1.6 : -1.4) * visibility(after, next, t);
  }
  score -= p.shot.power * .1;
  applyOutcome(out, after, t);
  return { ...p, called, score, after, next };
}

export function search({ state, balls, level }: Search): Plan {
  const t = tableFor(state.mode);
  const id = cueId(state);
  const cue = balls.find(b => b.id === id)!;
  const kitchen = state.placement === 'kitchen';
  const original = { x: cue.x, z: cue.z };
  const setups = [original];
  if (state.placement) {
    const lanes = kitchen ? [-.94, -.82, -.69, -.55] : [-.94, -.74, -.53, -.27, 0, .27, .53, .74, .94];
    for (const x of lanes) for (const z of [-.77, -.50, -.23, 0, .23, .50, .77]) {
      setups.push({ x: x * t.x, z: z * t.z });
    }
  }
  const positions = state.placement ? setups.filter(p => canPlace(balls, t, id, p.x, p.z, kitchen)) : setups;
  const maxSetups = Math.min(positions.length, 3 + level * 2);
  const candidates: Candidate[] = [];
  for (let i = 0; i < maxSetups; i++) {
    const position = positions[Math.round(i * (positions.length - 1) / Math.max(maxSetups - 1, 1))];
    const copy = balls.map(b => ({ ...b }));
    if (state.placement) place(copy, t, id, position.x, position.z, kitchen);
    const limit = Math.floor(budgets[level] / maxSetups);
    for (const plan of options(copy, state, t, level, limit)) {
      candidates.push(rate({ ...plan, position: state.placement ? position : undefined }, copy, state, t, level));
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  if (carom(state.mode) && level >= 2) {
    const seeds = candidates.slice(0, level === 4 ? 8 : level === 3 ? 5 : 3);
    for (const seed of seeds) {
      for (let i = 0; i < 8; i++) {
        const shot = { ...seed.shot, angle: seed.shot.angle + (Math.random() - .5) * .038,
          side: Math.max(-.85, Math.min(.85, seed.shot.side + (Math.random() - .5) * .65)),
          power: Math.max(.08, Math.min(1, seed.shot.power + (Math.random() - .5) * .23)) };
        candidates.push(rate({ shot, called: null }, balls, state, t, level));
      }
    }
    candidates.sort((a, b) => b.score - a.score);
  }
  const finalists = candidates.slice(0, level === 4 ? 6 : level === 3 ? 3 : 1);
  for (const c of finalists) {
    if (level < 3 || c.next?.winner !== null || c.next.placement || c.next.breakChoice || !c.after) continue;
    const replies = options(c.after, c.next, t, level, level === 4 ? 25 : 12);
    const future = Math.max(...replies.map(reply => rate(reply, c.after!, c.next!, t, 1).score));
    c.score += (c.next.turn === state.turn ? 1 : -1) * .24 * Math.max(-12, Math.min(19, future));
  }
  finalists.sort((a, b) => b.score - a.score);
  const best = finalists[0];
  const error = [.105, .037, .011, .004, 0][level];
  return {
    position: best.position, called: best.called,
    shot: { ...best.shot, angle: best.shot.angle + (Math.random() - .5) * error,
      power: Math.max(.05, Math.min(1, best.shot.power + (Math.random() - .5) * error * 1.6)) },
    returnPush: state.pushReturn && best.score < -3,
  };
}
