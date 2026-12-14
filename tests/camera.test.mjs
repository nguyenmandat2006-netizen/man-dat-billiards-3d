import assert from 'node:assert/strict';
import test from 'node:test';
import { Quaternion, Vector3 } from 'three';
import { CameraMotion, FollowFocus } from '../src/camera-motion.ts';
import { STEP, makeBall, moving, rack, step, strike, tableFor } from '../src/physics.ts';

test('Camera spring limits speed and acceleration and settles consistently across frame rates', () => {
  const destination = new Vector3(1.1, 2.9, .75);
  const facing = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 1.3);
  const simulate = fps => {
    const rig = new CameraMotion();
    const eye = new Vector3(-1.6, .5, 0);
    const angle = new Quaternion();
    const dt = 1 / fps;
    let poseAtOneSecond;
    let previousVelocity = new Vector3(), previousAngular = 0;
    for (let frame = 0; frame < fps * 3; frame++) {
      const prevEye = eye.clone(), prevAngle = angle.clone();
      rig.update(eye, angle, destination, facing, dt);
      const velocity = eye.clone().sub(prevEye).divideScalar(dt);
      const angular = angle.angleTo(prevAngle) / dt;
      assert.ok(velocity.length() <= 5.601);
      assert.ok(velocity.distanceTo(previousVelocity) <= 28 * dt + .05);
      assert.ok(angular <= 3.201 && angular - previousAngular <= 12 * dt + .001);
      previousVelocity = velocity;
      previousAngular = angular;
      if (frame === fps - 1) poseAtOneSecond = eye.clone();
    }
    assert.ok(eye.distanceTo(destination) < .001 && angle.angleTo(facing) < .001);
    return poseAtOneSecond;
  };
  const reference = simulate(60);
  assert.ok(reference.distanceTo(simulate(30)) < .065);
  assert.ok(reference.distanceTo(simulate(120)) < .065);
});

test('Follow focus uses fixed-step interpolation and ignores movement within its dead zone', () => {
  const cue = makeBall(0, 0, 0, tableFor('eight'));
  const focus = new FollowFocus();
  focus.reset(cue);
  cue.x = .06;
  cue.vx = .7;
  focus.update(cue, [cue], 1);
  assert.equal(focus.center.x, 0);
  cue.x = .60;
  focus.update(cue, [cue], 1, { previous: new Float64Array([.20, 0]), blend: .5 });
  assert.ok(focus.center.x > .26 && focus.center.x < .29);
  cue.vx = .02;
  cue.x = 1.24;
  focus.update(cue, [cue], 3);
  assert.ok(Math.abs(focus.center.x - .29) < .001);
  cue.state = 'drop';
  focus.update(cue, [cue], 1);
  assert.ok(Math.abs(focus.center.x - .29) < .001);
});

test('Follow focus opens over a full-power break and recovers as the balls stop', () => {
  const t = tableFor('eight');
  const balls = rack('eight');
  const cue = balls[0];
  const focus = new FollowFocus();
  focus.reset(cue);
  strike(cue, { angle: 0, power: 1, side: 0, vertical: 0, elevation: .03 }, t);
  let maxSpread = 0, collisions = 0;
  for (let frame = 0; frame < 1200; frame++) {
    for (let i = 0; i < 4; i++) step(balls, t, event => { if (event.kind === 'ball') collisions++; });
    const last = focus.center.clone();
    focus.update(cue, balls, STEP * 4);
    assert.ok(last.distanceTo(focus.center) < .15);
    maxSpread = Math.max(maxSpread, focus.spread);
    if (!moving(balls, t)) break;
  }
  assert.ok(collisions > 8 && maxSpread > .3);
  const settled = focus.center.clone();
  focus.update(cue, balls, 4);
  assert.ok(focus.center.distanceTo(settled) < .11 && focus.spread < .035);
});

test('A cue ball falling under gravity does not carry the camera into a pocket', () => {
  const t = tableFor('eight');
  const pocket = t.pockets.find(p => p.side && p.z > 0);
  const cue = makeBall(0, pocket.x, pocket.z - .33, t);
  const focus = new FollowFocus();
  focus.reset(cue);
  strike(cue, { angle: Math.PI / 2, power: 1, side: 0, vertical: 0, elevation: .03 }, t);

  let entered = false;
  for (let frame = 0; frame < 120 && cue.state !== 'gone'; frame++) {
    for (let i = 0; i < 4; i++) step([cue], t, event => { if (event.kind === 'pocket') entered = true; });
    const last = focus.center.clone();
    focus.update(cue, [cue], STEP * 4);
    assert.equal(focus.center.y, 0);
    assert.ok(last.distanceTo(focus.center) < .03);
  }
  assert.ok(entered);
  assert.equal(cue.state, 'gone');
});
