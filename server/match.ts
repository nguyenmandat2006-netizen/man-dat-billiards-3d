import { carom, fitCue, moving, place, spot, STEP, step, strike, type Ball, type Event, type Mode, type Shot } from '../src/physics.ts';
import { applyOutcome, automaticCall, cueId, judge, newTable, opponent, targets, type Call, type Player } from '../src/rules.ts';

export type Match = ReturnType<typeof newTable>;
export type Replay = { frames: Ball[][]; impacts: { frame: number; event: Event }[]; shot: Shot; interval: number; started: number };

export const modes: Mode[] = ['eight', 'nine', 'libre', 'three'];
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
export function shotInput(value: unknown, preview = false): Shot {
  if (!value || typeof value !== 'object') throw Error('Cú đánh không hợp lệ');
  const { angle, power, side, vertical, elevation } = value as Shot;
  if (![angle, power, side, vertical, elevation].every(finite) || Math.abs(angle) > 8 * Math.PI ||
    power < (preview ? 0 : .001) || power > 1 || Math.hypot(side, vertical) > 1.02 || elevation < 0 || elevation > .65)
    throw Error('Thông số cơ hoặc lực không hợp lệ');
  return { angle, power, side, vertical, elevation };
}

export function play(match: Match, player: Player, input: unknown, call: unknown, push: boolean, goal: number, now: number) {
  const { state, table, balls } = match;
  if (state.turn !== player || state.winner !== null || state.placement || state.breakChoice || moving(balls, table))
    throw Error('Chưa thể đánh');
  if (push && !state.pushAvailable) throw Error('Chưa được push-out');
  const cue = balls.find(ball => ball.id === cueId(state) && ball.state === 'table');
  if (!cue) throw Error('Chưa có bi chủ hợp lệ');
  const shot = fitCue(cue, shotInput(input), table, balls);
  let called: Call = null;
  if (call != null) {
    const pick = call as Exclude<Call, string | null>;
    if (state.mode !== 'eight' || state.opening || (call !== 'safety' &&
      (!targets(state, balls).includes(pick.ball) || !Number.isInteger(pick.pocket) || !table.pockets[pick.pocket])))
      throw Error('Gọi lỗ không hợp lệ');
    called = call as Call;
  }
  called ??= automaticCall(state, balls, table, shot);
  const before = structuredClone(balls);
  const frames = [before], impacts: Replay['impacts'] = [], events: Event[] = [];
  const stride = 12;
  let ticks = 0;
  const cueHit = strike(cue, shot, table);
  while (moving(balls, table) && ticks < 40 / STEP) {
    step(balls, table, event => {
      events.push(event);
      if (impacts.length < 600 && ['ball', 'rail', 'pocket'].includes(event.kind))
        impacts.push({ frame: Math.floor(ticks / stride), event });
    });
    if (++ticks % stride === 0) frames.push(structuredClone(balls));
  }
  if (moving(balls, table)) throw Error('Cú đánh không ổn định. Vui lòng đánh lại');
  if (ticks % stride) frames.push(structuredClone(balls));
  const outcome = judge(state, before, events, called, push, balls);
  if (carom(state.mode)) outcome.next.winner = outcome.next.scores[player] >= goal ? player : null;
  match.state = outcome.next;
  applyOutcome(outcome, balls, table);
  const interval = stride * STEP * 1000;
  const replay: Replay = { frames, impacts, shot, interval, started: now + 150 };
  return { replay, cueHit, outcome, potted: events.filter(event => event.kind === 'pocket' && event.id !== cue.id).length };
}

export function placeCue(match: Match, player: Player, x: unknown, z: unknown) {
  const { state, balls, table } = match;
  if (!state.placement || state.turn !== player || state.breakChoice || state.winner !== null || !finite(x) || !finite(z) ||
      !place(balls, table, cueId(state), x, z, state.placement === 'kitchen')) throw Error('Vị trí bi chủ không hợp lệ');
  state.placement = null;
}

export function breakDecision(match: Match, choice: unknown) {
  const state = match.state;
  const allowed = state.breakChoice === 'weak' ? ['keep', 'rerack', 'return'] :
    state.breakChoice === 'foul' ? ['keep', 'position'] : ['keep', 'rerack'];
  if (!state.breakChoice || !allowed.includes(String(choice))) throw Error('Lựa chọn cú phá không hợp lệ');
  state.breakChoice = null;
  if (choice === 'rerack' || choice === 'return') {
    const turn = choice === 'return' ? opponent(state.turn) : state.turn;
    Object.assign(match, newTable(state.mode));
    match.state.turn = turn;
    return;
  }
  if (choice === 'position') state.placement = null;
  if (state.placement) spot(match.balls, match.table, cueId(state), -match.table.x / 2 - .11, 0, true);
}
