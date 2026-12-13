import assert from 'node:assert/strict';
import test from 'node:test';
import { placeCue, play, shotInput } from '../server/match.ts';
import { newTable } from '../src/rules.ts';

const shot = { power: .88, angle: 0, side: 0, vertical: 0, elevation: .035 };

test('Online match uses shared physics and rejects shots outside the current turn and setup', () => {
  for (const mode of ['eight', 'nine', 'libre', 'three']) {
    const match = newTable(mode);
    assert.throws(() => play(match, 1, shot, null, false, 3, 0), /Chưa thể/);
    if (match.state.placement) {
      assert.throws(() => play(match, 0, shot, null, false, 3, 0), /Chưa thể/);
      assert.throws(() => placeCue(match, 0, .55, 0), /không hợp lệ/);
      placeCue(match, 0, -.9, .1);
    }
    const initial = structuredClone(match);
    assert.throws(() => shotInput({ ...shot, power: 1.01 }), /không hợp lệ/);
    assert.throws(() => shotInput({ ...shot, angle: NaN }), /không hợp lệ/);
    const result = play(match, 0, shot, null, false, 3, 500);
    assert.deepEqual(result, play(initial, 0, shot, null, false, 3, 500));
    assert.deepEqual(match, initial);
    assert.ok(result.replay.frames.length > 1);
    assert.equal(result.replay.frames[0].length, match.balls.length);
  }
});
