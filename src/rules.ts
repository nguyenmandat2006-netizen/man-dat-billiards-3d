import { active, carom, cornerZone, rack, spot, tableFor, type Ball, type Event, type Mode, type Shot, type Table } from './physics.ts';

export const MODES = {
  eight: { name: '8 bi', full: 'Bida lỗ 8 bi', target: 7 },
  nine: { name: '9 bi', full: 'Bida lỗ 9 bi', target: 9 },
  libre: { name: 'Libre', full: 'Bida Libre', target: 10 },
  three: { name: '3 băng', full: 'Bida 3 băng', target: 5 },
};
export const LEVELS = ['Tân thủ', 'Trung bình', 'Chuyên nghiệp', 'Cao thủ', 'Huyền thoại'];
type Group = 'solids' | 'stripes';
export type Player = 0 | 1;
export type RuleState = {
  mode: Mode; turn: Player; groups: [Group | null, Group | null]; scores: [number, number];
  fouls: [number, number]; opening: boolean; pushAvailable: boolean; pushReturn: boolean;
  placement: 'any' | 'kitchen' | null; winner: Player | null;
  libreInside: number;
  breakChoice: 'weak' | 'black' | 'black-foul' | 'foul' | null;
};
export type Call = { ball: number; pocket: number } | 'safety' | null;
export type Outcome = { next: RuleState; foul: string; message: string; point: number; respot: number[]; rerack: boolean; striker: number };
export const opponent = (p: Player): Player => p === 0 ? 1 : 0;
export const groupOf = (id: number): Group | null => id > 0 && id < 8 ? 'solids' : id > 8 ? 'stripes' : null;
export const cueId = (s: RuleState) => carom(s.mode) && s.turn === 1 ? 2 : 0;
export const initial = (mode: Mode): RuleState => ({
  mode, turn: 0, groups: [null, null], scores: [0, 0], fouls: [0, 0], opening: true,
  pushAvailable: false, pushReturn: false, placement: carom(mode) ? null : 'kitchen', winner: null, libreInside: -1, breakChoice: null,
});
export function targets(s: RuleState, balls: Ball[]): number[] {
  const live = active(balls).map(b => b.id).filter(id => id !== cueId(s));
  if (carom(s.mode)) return live;
  if (!live.length) return [];
  if (s.mode === 'nine') return [Math.min(...live)];
  const group = s.groups[s.turn];
  const own = live.filter(id => group ? groupOf(id) === group : groupOf(id) !== null);
  if (s.opening) return live;
  if (!group && (!live.some(id => groupOf(id) === 'solids') || !live.some(id => groupOf(id) === 'stripes'))) return live;
  return own.length ? own : group ? live.filter(id => id === 8) : own;
}

export function automaticCall(s: RuleState, balls: Ball[], t: Table, shot: Shot): Call {
  if (s.mode !== 'eight' || s.opening) return null;
  const cue = balls.find(b => b.id === cueId(s))!;
  const angle = shot.angle - shot.side * .029 * shot.power;
  const x = Math.cos(angle), z = Math.sin(angle);
  const diameter = 2 * t.r;
  let hit: { ball: Ball; d: number } | null = null;
  for (const b of active(balls)) {
    if (b === cue || b.id === 8) continue;
    const dx = b.x - cue.x, dz = b.z - cue.z;
    const along = dx * x + dz * z;
    const offset = dx * z - dz * x;
    if (along < 0 || Math.abs(offset) >= diameter) continue;
    const d = along - Math.sqrt(diameter ** 2 - offset ** 2);
    if (!hit || hit.d > d) hit = { ball: b, d };
  }
  if (!hit || !targets(s, balls).includes(hit.ball.id)) return null;
  const dx = (hit.ball.x - cue.x - x * hit.d) / diameter;
  const dz = (hit.ball.z - cue.z - z * hit.d) / diameter;
  const pocket = t.pockets.findIndex(p => {
    const px = p.x - hit!.ball.x, pz = p.z - hit!.ball.z;
    return px * dx + pz * dz > 0 && Math.abs(px * dz - pz * dx) < .078;
  });
  return pocket < 0 ? null : { ball: hit.ball.id, pocket };
}

export function judge(s: RuleState, before: Ball[], events: Event[], called: Call, push: boolean, after = before,
  pointTarget = MODES[s.mode].target): Outcome {
  const a = s.turn, b = opponent(a), id = cueId(s);
  const next: RuleState = { ...s, groups: [...s.groups], scores: [...s.scores], fouls: [...s.fouls],
    opening: false, pushAvailable: false, pushReturn: false, placement: null, libreInside: -1, breakChoice: null };
  const result: Outcome = { next, foul: '', message: 'Đổi lượt', point: 0, respot: [], rerack: false, striker: id };
  const firstIndex = events.findIndex(e => e.kind === 'ball' && (e.id === id || e.other === id));
  const first = events[firstIndex];
  const firstId = first && (first.id === id ? first.other : first.id);
  const pockets = events.filter(e => e.kind === 'pocket' && e.id !== id);
  const off = events.filter(e => e.kind === 'off');
  const scratch = events.some(e => e.kind === 'pocket' && e.id === id);
  const lost = scratch || off.length > 0;
  const legal = targets(s, before);
  const pushOut = s.mode === 'nine' && s.pushAvailable && push;
  const declared = called && called !== 'safety' ? called : null;
  const calledPocket = declared && pockets.find(e => e.id === declared.ball && e.other === declared.pocket && legal.includes(e.id));
  let keep = false;
  if (carom(s.mode)) {
    let rails = 0;
    const hit = new Set<number>();
    for (const e of events) {
      if (e.kind === 'rail' && e.id === id) rails++;
      if (e.kind === 'ball' && (e.id === id || e.other === id)) {
        hit.add((e.id === id ? e.other : e.id)!);
        if (hit.size === 2) break;
      }
    }
    const t = tableFor(s.mode);
    const sameZone = (balls: Ball[]) => {
      if (!t.libre) return -1;
      const zones = balls.filter(b => b.id !== id && b.state === 'table').map(b => cornerZone(t, b));
      return zones.length === 2 && zones[0] === zones[1] ? zones[0] : -1;
    };
    const startZone = sameZone(before), endZone = sameZone(after);
    const stayed = startZone >= 0 && startZone === endZone &&
      !events.some(e => e.kind === 'zone-exit' && e.id !== id && e.other === startZone);
    if (lost) {
      result.foul = 'Bi văng khỏi bàn';
      if (s.mode === 'libre') result.rerack = true;
      else result.respot.push(...off.map(e => e.id));
    } else if (s.opening && (firstId !== 1 || events.slice(0, firstIndex).some(e => e.kind === 'rail' && e.id === id))) {
      result.foul = 'Cú khai cuộc phải đánh trực tiếp bi đỏ';
    } else if (hit.size === 2 && stayed && s.libreInside === startZone) {
      result.foul = 'Phải đưa ít nhất một bi mục tiêu ra khỏi vùng giới hạn';
    } else if (hit.size === 2 && (s.mode === 'libre' || rails >= 3)) {
      result.point = 1;
      next.scores[a]++;
      next.libreInside = stayed ? endZone : -1;
      keep = true;
      result.message = '+1 điểm';
      if (next.scores[a] >= pointTarget) next.winner = a;
    } else if (hit.size === 2 && s.mode === 'three') {
      result.message = 'Chưa đủ 3 băng trước bi mục tiêu thứ hai';
    }
  } else {
    const afterContact = events.slice(firstIndex + 1);
    const breakRails = new Set(afterContact.filter(e => e.kind === 'rail' && e.id !== id).map(e => e.id)).size;
    const weakBreak = s.opening && pockets.length === 0 && breakRails < 4 && !lost;
    if (scratch) result.foul = 'Bi chủ rơi vào lỗ';
    else if (off.length) result.foul = 'Bi văng khỏi bàn';
    else if (!pushOut && firstId === undefined) result.foul = 'Bi chủ không chạm bi mục tiêu';
    else if (!pushOut && !legal.includes(firstId!)) result.foul = 'Chạm sai bi đầu tiên';
    else if (s.opening && pockets.length === 0 && breakRails < 4) result.foul = 'Phá bi thiếu 4 bi mục tiêu chạm băng';
    else if (!pushOut && !s.opening && !afterContact.some(e => e.kind === 'rail' || e.kind === 'pocket')) result.foul = 'Sau va chạm phải có bi chạm băng hoặc xuống lỗ';

    if (s.mode === 'eight') {
      const black = pockets.find(e => e.id === 8);
      if (s.opening && (black || off.some(e => e.id === 8))) result.respot.push(8);
      if (s.opening) {
        if (black) next.breakChoice = result.foul ? 'black-foul' : 'black';
        else if (weakBreak) next.breakChoice = 'weak';
        else if (result.foul && !scratch && !off.some(e => e.id === id)) next.breakChoice = 'foul';
      }
      if (!s.opening && (black || off.some(e => e.id === 8))) {
        const valid = black && !result.foul && calledPocket?.id === 8;
        next.winner = valid ? a : b;
        result.message = valid ? 'Đưa bi 8 vào đúng lỗ đã gọi' : 'Mất ván với bi 8';
      }
      if (!result.foul && next.winner === null) {
        const group = next.groups[a];
        if (s.opening) keep = pockets.length > 0;
        else if (group) keep = Boolean(calledPocket && groupOf(calledPocket.id) === group);
        else {
          const chosen = calledPocket && groupOf(calledPocket.id);
          if (chosen) {
            next.groups[a] = chosen;
            next.groups[b] = chosen === 'solids' ? 'stripes' : 'solids';
            keep = true;
          }
        }
      }
      for (const player of [0, 1] as const) {
        const group = next.groups[player];
        if (group) next.scores[player] = 7 - active(before).filter(item =>
          groupOf(item.id) === group && !pockets.some(e => e.id === item.id) && !off.some(e => e.id === item.id)).length;
      }
    } else {
      const nine = pockets.some(e => e.id === 9);
      if ((nine && (result.foul || pushOut)) || off.some(e => e.id === 9)) result.respot.push(9);
      if (nine && !result.foul && !pushOut) {
        next.winner = a;
        result.message = 'Đưa bi 9 vào lỗ hợp lệ';
      }
      if (result.foul) {
        next.fouls[a]++;
        if (next.fouls[a] === 3) {
          next.winner = b;
          result.message = 'Mất ván vì 3 lỗi liên tiếp';
        }
      } else {
        next.fouls[a] = 0;
        keep = !pushOut && pockets.length > 0;
        next.pushAvailable = s.opening && next.winner === null;
        next.pushReturn = pushOut;
        next.scores[a] += pockets.filter(e => !result.respot.includes(e.id)).length;
        if (pushOut) result.message = 'Push-out. Đánh tiếp hoặc trả lượt';
      }
    }
    if (result.foul && next.winner === null && next.breakChoice !== 'weak') {
      next.placement = s.mode === 'eight' && s.opening ? 'kitchen' : 'any';
    }
  }
  if (!keep) next.turn = b;
  if (keep && result.point === 0 && next.winner === null) result.message = 'Tiếp tục lượt';
  return result;
}

export function applyOutcome(out: Outcome, balls: Ball[], t: Table) {
  if (out.rerack) balls.splice(0, balls.length, ...rack(out.next.mode));
  for (const id of out.respot) spot(balls, t, id, out.next.mode !== 'three' || id === 1 ? t.x / 2
    : id === out.striker ? -t.x / 2 : 0, 0);
  if (out.next.placement && !out.next.breakChoice) spot(balls, t, cueId(out.next), -t.x / 2 - .11, 0, out.next.placement === 'kitchen');
}
export const newTable = (mode: Mode) => ({ balls: rack(mode), table: tableFor(mode), state: initial(mode) });
