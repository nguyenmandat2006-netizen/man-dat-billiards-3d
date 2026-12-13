import test from 'node:test';
import assert from 'node:assert/strict';
import { canPlace, cornerZone, fitCue, makeBall, moving, place, rack, step, strike, tableFor } from '../src/physics.ts';
import { applyOutcome, automaticCall, initial, judge, targets } from '../src/rules.ts';
import { PullPower } from '../src/power.ts';
import { search } from '../src/ai.ts';
import { aimPoint, cueOpacity, cushionProximity } from '../src/aim-view.ts';
import { railBoundary } from '../src/table-model.ts';
import { ballColor } from '../src/ball-colors.ts';

const shot = (overrides = {}) => ({ angle: 0, power: .5, side: 0, vertical: 0, elevation: 0, ...overrides });
const hit = (other, id = 0) => ({ kind: 'ball', id, other, strength: 1 });
const rail = id => ({ kind: 'rail', id, strength: 1 });
const pocket = (id, other = 1) => ({ kind: 'pocket', id, other, strength: 1 });
const off = id => ({ kind: 'off', id, strength: 1 });

test('The visible cushion noses close along the original collision boundary in each mode', () => {
  for (const mode of ['eight', 'nine', 'libre', 'three']) {
    const t = tableFor(mode), segments = railBoundary(t);
    const pockets = t.pockets.flatMap(p => p.walls);
    assert.equal(segments.length, t.pockets.length ? pockets.length + 6 : 4);
    for (const [i, segment] of segments.entries()) {
      assert.deepEqual(segment.b, segments[(i + 1) % segments.length].a);
      if (segment.kind === 'rail') {
        assert.ok((segment.a.x === segment.b.x && Math.abs(segment.a.x) === t.x) ||
          (segment.a.z === segment.b.z && Math.abs(segment.a.z) === t.z));
      } else assert.ok(pockets.some(wall => wall.a === segment.a && wall.b === segment.b));
    }
  }
  assert.equal(new Set(Array.from({ length: 9 }, (_, i) => ballColor(i, true))).size, 9);
  for (let id = 9; id <= 15; id++) assert.equal(ballColor(id, true), ballColor(id - 8, true));
  assert.equal(new Set([0, 1, 2].map(id => ballColor(id, false))).size, 3);
});
const evaluate = (mode, events, state = {}, called = null, push = false) =>
  judge({ ...initial(mode), opening: false, ...state }, rack(mode), events, called, push);
const advance = (balls, table) => {
  const events = [];
  for (let i = 0; i < 6500 && moving(balls, table); i++) step(balls, table, e => events.push(e));
  assert.equal(moving(balls, table), false);
  assert.ok(balls.every(b => Number.isFinite(b.x) && Number.isFinite(b.z) && Number.isFinite(b.y)));
  return events;
};

test('Cue body fades at all four rails and corners while the sightline stays on the shot axis', () => {
  const t = tableFor('eight');
  const nearX = t.x - t.r - .02;
  const nearZ = t.z - t.r - .02;
  for (const cue of [
    { x: nearX, z: 0 }, { x: -nearX, z: 0 }, { x: 0, z: nearZ }, { x: 0, z: -nearZ },
    ...[-1, 1].flatMap(x => [-1, 1].map(z => ({ x: x * nearX, z: z * nearZ }))),
  ]) {
    assert.equal(cushionProximity(t, cue), 1);
    for (const angle of [0, .6, 1.57, 2.8, 3.14, 4.55, 5.9]) {
      const x = Math.cos(angle), z = Math.sin(angle);
      const camera = aimPoint(cue, x, z, -1.44);
      const look = aimPoint(cue, x, z, .55);
      const dx = look.x - camera.x, dz = look.z - camera.z;
      assert.ok(Math.abs(dx * z - dz * x) < 1e-12);
      assert.ok((cue.x - camera.x) * x + (cue.z - camera.z) * z > 0);
    }
  }
  const values = [.04, .08, .12, .16, .18, .25].map(gap =>
    cushionProximity(t, { x: t.x - t.r - gap, z: 0 }));
  assert.ok(values.slice(1, -1).every((v, i) => v < values[i]));
  assert.equal(values.at(-1), 0);
  assert.ok(Math.abs(cueOpacity(1, .035, 0) - .35) < 1e-12);
  assert.ok(Math.abs(cueOpacity(1, .62, .2) - .20) < 1e-12);
  assert.equal(cueOpacity(0, .62, .2), 1);
  assert.ok(cueOpacity(1, .4, .12) < cueOpacity(1, .21, .12));
});

test('Pool setup checks the head string, collisions, rails and holes, while carom has no ball in hand', () => {
  for (const mode of ['eight', 'nine']) {
    const state = initial(mode), t = tableFor(mode), balls = rack(mode);
    assert.equal(state.placement, 'kitchen');
    assert.ok(place(balls, t, 0, -.95, .19, true));
    const before = { ...balls[0] };
    assert.ok(!place(balls, t, 0, 0, 0, true));
    const object = balls.find(b => b.id === 1);
    assert.ok(!place(balls, t, 0, object.x, object.z));
    assert.ok(!place(balls, t, 0, t.x, 0));
    assert.ok(!place(balls, t, 0, 0, t.z - t.r - .002));
    assert.deepEqual(balls[0], before);
    assert.ok(place(balls, t, 0, 0, 0));
    const foul = judge({ ...state, opening: false, turn: 1, placement: null }, balls, [pocket(0)], null, false);
    assert.equal(foul.next.turn, 0);
    assert.equal(foul.next.placement, 'any');
  }
  for (const mode of ['libre', 'three']) {
    const state = initial(mode);
    assert.equal(state.placement, null);
    assert.equal(judge(state, rack(mode), [off(0)], null, false).next.placement, null);
  }
});

test('AI chooses a valid cue-ball placement even when its previous position is illegal', () => {
  for (const [mode, placement, level] of [['eight', 'kitchen', 0], ['nine', 'any', 2]]) {
    const balls = rack(mode), t = tableFor(mode);
    balls[0].x = t.x;
    const plan = search({ state: { ...initial(mode), placement }, balls, level });
    assert.ok(canPlace(balls, t, 0, plan.position.x, plan.position.z, placement === 'kitchen'));
    assert.equal(balls[0].x, t.x);
  }
});

test('Pull starts at zero, cancels safely, clamps to 100%, and fires once on release', () => {
  const updates = [], fires = [];
  const gesture = new PullPower(v => updates.push(v), v => fires.push(v));
  assert.equal(gesture.start(1, 10, 100), true);
  assert.equal(gesture.start(2, 10, 100), false);
  gesture.move(2, 100);
  assert.equal(gesture.value, 0);
  gesture.move(1, 55);
  assert.equal(gesture.value, .45);
  gesture.end(1, 10);
  assert.deepEqual(fires, []);
  gesture.start(1, 10, 100);
  gesture.move(1, 93);
  gesture.cancel(1);
  gesture.end(1, 93);
  assert.deepEqual(fires, []);
  gesture.start(3, 10, 100);
  gesture.move(3, 180);
  gesture.end(3, 180);
  gesture.end(3, 180);
  assert.deepEqual(fires, [1]);
  assert.equal(updates.at(-1), 0);
});

test('Table layouts, balls and sizes match each of the four disciplines', () => {
  for (const [mode, count, pockets] of [['eight', 16, 6], ['nine', 10, 6], ['libre', 3, 0], ['three', 3, 0]]) {
    const balls = rack(mode);
    const t = tableFor(mode);
    assert.equal(balls.length, count);
    assert.equal(t.pockets.length, pockets);
    assert.equal(new Set(balls.map(b => b.id)).size, count);
    for (const b of balls) assert.ok(canPlace(balls.filter(other => other.id === b.id), t, b.id, b.x, b.z));
    assert.equal(t.x, t.z * 2);
  }
  assert.equal(rack('eight')[5].id, 8);
  assert.equal(rack('nine')[5].id, 9);
});

test('Fixed steps transmit momentum at break speed and settle', () => {
  const t = tableFor('nine'), balls = rack('nine');
  strike(balls[0], shot({ power: 1 }), t);
  const e = advance(balls, t);
  assert.ok(e.some(e => e.kind === 'ball' && e.id === 0 && e.other === 1));
  assert.ok(e.some(e => e.kind === 'rail'));
  assert.ok(balls.some(b => b.id > 1 && Math.abs(b.z) > .18));
});

test('Draw, stun and follow emerge from spin at the first head-on contact', () => {
  const t = tableFor('eight');
  const travelAfterImpact = vertical => {
    const cue = makeBall(0, 0, 0, t), object = makeBall(1, .30, 0, t);
    const input = strike(cue, shot({ power: .43, vertical }), t);
    assert.equal(input.miscue, false);
    let contact;
    for (let k = 0; k < 240; k++) {
      let hit = false;
      step([cue, object], t, e => { if (e.kind === 'ball') hit = true; });
      if (!contact && hit) {
        contact = { k, x: cue.x };
        assert.ok(object.vx > 2);
      }
      if (contact && k - contact.k === 42) return cue.x - contact.x;
    }
    assert.fail('Cue missed the head-on contact');
  };
  assert.ok(travelAfterImpact(-.64) < -.020);
  assert.ok(Math.abs(travelAfterImpact(-.10)) < .004);
  assert.ok(travelAfterImpact(.59) > .024);
  const cue = makeBall(0, 0, 0, t);
  assert.equal(strike(cue, shot({ side: .9, vertical: -.9 }), t).miscue, true);
  assert.equal(strike(cue, shot({ side: .35, vertical: .35 }), t).miscue, false);
  assert.ok(cue.spin > 0 && cue.rx > 0);
});

test('Cushion rebound is passive and responds to speed, incident angle and side spin', () => {
  const t = tableFor('three');
  const rebound = (speed, angle, spin) => {
    const b = makeBall(0, .2, t.z - t.r - .0008, t);
    b.vx = Math.sin(angle) * speed;
    b.vz = Math.cos(angle) * speed;
    b.spin = spin;
    const incoming = b.vx ** 2 + b.vz ** 2 + .4 * (b.spin * t.r) ** 2;
    let out;
    step([b], t, e => { if (e.kind === 'rail') out = { vx: b.vx, vz: b.vz }; });
    assert.ok(out);
    assert.ok(b.vx ** 2 + b.vz ** 2 + .4 * (b.spin * t.r) ** 2 <= incoming);
    return out;
  };
  assert.ok(Math.abs(rebound(1, 0, 0).vz) > Math.abs(rebound(7, 0, 0).vz) / 7);
  assert.ok(rebound(3, 0, -47).vx * rebound(3, 0, 47).vx < 0);
  assert.ok(Math.abs(rebound(3, .8, 0).vz / (3 * Math.cos(.8))) < Math.abs(rebound(3, 0, 0).vz / 3));
});

test('The opening allows a fast cross-mouth roll, a gentle gravity drop and a hard jaw rebound', () => {
  const t = tableFor('eight');
  const light = makeBall(0, 0, -.48, t);
  strike(light, shot({ angle: -Math.PI / 2, power: .14 }), t);
  const potted = advance([light], t);
  assert.deepEqual(potted.filter(e => e.kind === 'pocket' || e.kind === 'tray').map(e => e.kind), ['pocket', 'tray']);

  const across = makeBall(0, -.23, -.602, t);
  strike(across, shot({ power: 1 }), t);
  const grazing = [];
  for (let i = 0; i < 19; i++) step([across], t, e => grazing.push(e));
  assert.ok(across.x > .18 && across.state === 'table');
  assert.ok(!grazing.some(e => e.kind === 'pocket' || e.kind === 'off'));

  const hard = makeBall(0, .06, -.315, t);
  strike(hard, shot({ angle: -Math.PI / 2, power: 1 }), t);
  const jaw = advance([hard], t);
  assert.equal(jaw[0].surface, 'jaw');
  assert.ok(!jaw.some(e => e.kind === 'off'));
});

test('A dense full-power 8-ball break keeps balls in play and transfers energy across the rack', () => {
  const t = tableFor('eight'), balls = rack('eight');
  strike(balls[0], shot({ power: 1 }), t);
  const contacts = advance(balls, t);
  const distinct = new Set(contacts.filter(e => e.kind === 'ball').map(e => `${e.id}:${e.other}`));
  assert.ok(distinct.size >= 14);
  assert.ok(!contacts.some(e => e.kind === 'off'));
});

test('Top-level three-cushion AI can select and score a physical side-spin shot', () => {
  const create = initial('three'), t = tableFor('three'), balls = rack('three');
  const before = structuredClone(balls);
  const random = Math.random;
  let seed = 27;
  try {
    Math.random = () => ((seed = Math.imul(1664525, seed) + 1013904223 | 0) >>> 0) / 4294967296;
    const plan = search({ state: create, balls, level: 4 });
    assert.ok(Math.abs(plan.shot.side) > .25);
    assert.equal(strike(balls[0], fitCue(balls[0], plan.shot, t, balls), t).miscue, false);
    assert.equal(judge(create, before, advance(balls, t), null, false, balls).point, 1);
  } finally {
    Math.random = random;
  }
});

test('Pocket drop, airborne escape and side spin use simulated contacts', () => {
  const t = tableFor('eight');
  const intoPocket = makeBall(0, 0, 0, t);
  strike(intoPocket, shot({ angle: -Math.PI / 2, power: .34 }), t);
  assert.ok(advance([intoPocket], t).some(e => e.kind === 'pocket' && e.other === 1));
  assert.equal(intoPocket.state, 'gone');
  const jump = makeBall(0, 0, .29, t);
  strike(jump, shot({ angle: Math.PI / 2, power: .99, elevation: .62 }), t);
  assert.ok(advance([jump], t).some(e => e.kind === 'off'));
  const cushion = (side) => {
    const b = makeBall(0, -.5, 0, t);
    strike(b, shot({ angle: Math.PI / 2, power: .65, side }), t);
    let vx;
    for (let i = 0; i < 500 && vx === undefined; i++) step([b], t, e => { if (e.kind === 'rail') vx = b.vx; });
    return vx;
  };
  assert.ok(cushion(-.85) * cushion(.85) < 0);
});

test('A cue against the cushion can play a low stroke while keeping manual elevation', () => {
  for (const mode of ['eight', 'three']) {
    const t = tableFor(mode);
    const ball = makeBall(0, -t.x + t.r + .001, .24, t);
    const flat = shot({ vertical: -.7 });
    const fitted = fitCue(ball, flat, t, [ball]);
    assert.ok(fitted.elevation <= .25);
    assert.ok(fitted.vertical > flat.vertical);
    assert.equal(fitCue(ball, shot({ elevation: .6, vertical: .85 }), t, [ball]).elevation, .6);
    ball.x = .5;
    assert.deepEqual(fitCue(ball, flat, t, [ball]), flat);
  }
});

test('Full-power center shots enter all six pockets, while grazes stay on the table', () => {
  const t = tableFor('eight');
  for (const [i, p] of t.pockets.entries()) {
    const inwardX = p.side ? 0 : -Math.sign(p.x) * Math.SQRT1_2;
    const inwardZ = -Math.sign(p.z) * (p.side ? 1 : Math.SQRT1_2);
    const angle = Math.atan2(-inwardZ, -inwardX);
    for (const offset of [-.105, -.082, -.065, -.045, 0, .045, .065, .082, .105]) {
      const b = makeBall(0, p.x + .33 * inwardX - inwardZ * offset,
        p.z + .33 * inwardZ + inwardX * offset, t);
      strike(b, shot({ angle, power: 1 }), t);
      const events = advance([b], t);
      assert.ok(!events.some(e => e.kind === 'off'), 'pocket ' + i + ', offset ' + offset);
      if (offset === 0) assert.deepEqual(events.filter(e => e.kind === 'pocket').map(e => e.other), [i]);
      else assert.ok(events.some(e => e.kind === 'rail' || e.kind === 'pocket'));
    }
  }
});

test('A ball resting over the former rear shelf falls through each pocket', () => {
  const t = tableFor('eight');
  for (const [i, p] of t.pockets.entries()) {
    const d = p.radius + .008;
    const angle = Math.atan2(Math.sign(p.z), p.side ? 0 : Math.sign(p.x));
    const b = makeBall(0, p.x + Math.cos(angle) * d, p.z + Math.sin(angle) * d, t);
    const events = [];
    for (let frame = 0; frame < 120 && b.state !== 'gone'; frame++) step([b], t, e => events.push(e));
    assert.deepEqual(events.map(e => [e.kind, e.other]), [['pocket', i], ['tray', i]]);
  }
});

test('Both pool modes use regulation playing dimensions and lip-to-lip widths', () => {
  for (const mode of ['eight', 'nine']) {
    const table = tableFor(mode);
    assert.deepEqual([2 * table.x, 2 * table.z, 2 * table.r, table.mass], [2.54, 1.27, .05715, .170]);
    for (const p of table.pockets) {
      const a = p.walls[0].a, b = p.walls.at(-1).b;
      assert.ok(Math.abs(Math.hypot(a.x - b.x, a.z - b.z) - (p.side ? .128 : .115)) < 1e-9);
    }
  }
});

test('The rear guard rebounds a ball above the pocket opening', () => {
  const t = tableFor('eight'), p = t.pockets[1];
  const b = makeBall(0, p.x + .035, p.z + .070, t);
  b.y += .043;
  b.vz = -7;
  const events = advance([b], t);
  assert.equal(events[0]?.kind, 'rail');
  assert.ok(!events.some(e => e.kind === 'off'));
});

test('8-ball group assignment, safety, scratch, and called black', () => {
  const breakResult = evaluate('eight', [hit(1), pocket(1)], { opening: true });
  assert.deepEqual(breakResult.next.groups, [null, null]);
  assert.equal(breakResult.next.turn, 0);
  const group = evaluate('eight', [hit(1), pocket(1)], {}, { ball: 1, pocket: 1 });
  assert.deepEqual(group.next.groups, ['solids', 'stripes']);
  assert.equal(group.next.scores[0], 1);
  assert.equal(evaluate('eight', [hit(1), pocket(1)], {}, 'safety').next.turn, 1);
  assert.equal(evaluate('eight', [hit(1), pocket(0)], {}, null).next.placement, 'any');
  const black = rack('eight').filter(b => b.id === 0 || b.id >= 8);
  const state = { ...group.next, opening: false };
  assert.deepEqual(targets(state, black), [8]);
  assert.equal(judge(state, black, [hit(8), pocket(8)], { ball: 8, pocket: 1 }, false).next.winner, 0);
  assert.equal(judge(state, black, [hit(8), pocket(8)], { ball: 8, pocket: 0 }, false).next.winner, 1);
  assert.equal(evaluate('eight', [hit(1), pocket(8)], {}, null).next.winner, 1);
  const t = tableFor('eight');
  assert.deepEqual(automaticCall({ ...initial('eight'), opening: false },
    [makeBall(0, 0, .18, t), makeBall(1, 0, -.21, t)], t, shot({ angle: -Math.PI / 2 })), { ball: 1, pocket: 1 });
});

test('9-ball lowest-first combinations, consecutive fouls, push-out and re-spot', () => {
  assert.equal(evaluate('nine', [hit(1), pocket(9)]).next.winner, 0);
  const miss = evaluate('nine', [hit(3), pocket(9)], { fouls: [2, 0] });
  assert.equal(miss.next.winner, 1);
  assert.deepEqual(miss.respot, [9]);
  assert.match(miss.foul, /sai bi/);
  const validBreak = evaluate('nine', [hit(1), rail(1), rail(2), rail(3), rail(4)], { opening: true });
  assert.equal(validBreak.next.pushAvailable, true);
  const push = evaluate('nine', [], { pushAvailable: true }, null, true);
  assert.equal(push.foul, '');
  assert.equal(push.next.turn, 1);
  assert.equal(push.next.pushReturn, true);
});

test('Libre counts both objects and enforces escape from the corner', () => {
  assert.equal(evaluate('libre', [hit(1), hit(2)]).point, 1);
  assert.equal(evaluate('libre', [hit(1)]).point, 0);
  const t = tableFor('libre');
  const balls = [makeBall(0, 1.1, .46, t), makeBall(1, 1.32, .61, t), makeBall(2, 1.22, .56, t)];
  const x = cornerZone(t, balls[1]);
  const state = { ...initial('libre'), opening: false, libreInside: x };
  assert.equal(cornerZone(t, balls[2]), x);
  assert.equal(judge(state, balls, [hit(1), hit(2)], null, false).point, 0);
  assert.equal(judge(state, balls, [hit(1), { kind: 'zone-exit', id: 2, other: x, strength: 0 }, hit(2)], null, false).point, 1);
});

test('An offline carom point target changes when the match ends without changing points per shot', () => {
  const balls = rack('libre');
  const state = { ...initial('libre'), opening: false, scores: [2, 0] };
  const events = [hit(1), hit(2)];
  const result = judge(state, balls, events, null, false, balls, 3);
  assert.equal(result.point, 1);
  assert.equal(result.next.winner, 0);
  assert.equal(judge(state, balls, events, null, false).next.winner, null);
});

test('Three cushion counts only cue rails before the second object; respots escaped balls', () => {
  assert.equal(evaluate('three', [rail(0), hit(1), rail(0), rail(0), hit(2)]).point, 1);
  assert.equal(evaluate('three', [hit(1), rail(0), rail(0), rail(2), hit(2), rail(0)]).point, 0);
  const t = tableFor('three'), balls = rack('three');
  const out = evaluate('three', [off(2)]);
  const originalRed = { ...balls[1] };
  balls[2].state = 'gone';
  applyOutcome(out, balls, t);
  assert.deepEqual(balls[1], originalRed);
  assert.equal(balls[2].x, 0);
  assert.equal(balls[2].state, 'table');
});

test('All five AI levels return physical inputs and preserve the supplied rack', () => {
  for (const [i, mode] of ['eight', 'nine', 'libre', 'three', 'eight'].entries()) {
    const state = initial(mode), balls = rack(mode), snapshot = structuredClone(balls);
    const plan = search({ state, balls, level: i });
    assert.ok(Number.isFinite(plan.shot.angle));
    assert.ok(plan.shot.power > 0 && plan.shot.power <= 1);
    assert.deepEqual(balls, snapshot);
    const t = tableFor(mode);
    strike(balls[0], plan.shot, t);
    assert.ok(advance(balls, t).length > 0);
  }
});
