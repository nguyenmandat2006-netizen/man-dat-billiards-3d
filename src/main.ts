import './style.css';
import './match.css';
import { active, canPlace, carom, fitCue, moving, place, rack, spot, STEP, step, strike, type Ball, type Event, type Mode, type Shot } from './physics.ts';
import { applyOutcome, automaticCall, cueId, judge, LEVELS, MODES, newTable, opponent, targets, type Call } from './rules.ts';
import { Scene, type PlacementPreview, type Quality, type View } from './scene.ts';
import { ballColor } from './ball-colors.ts';
import { PullPower } from './power.ts';
import { Sound } from './sound.ts';
import type { Plan } from './ai.ts';
import { Online, type OnlinePacket, type RoomState } from './online.ts';
import type { Replay } from '../server/match.ts';
import { appearanceFrom, catalog, original, type Appearance } from './appearance.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const btn = (id: string) => $<HTMLButtonElement>(id);
const dialog = $<HTMLDialogElement>('dialog');
const body = $('dialog-body');
const viewport = $('viewport');
const slider = $('power');
const sound = new Sound();
const names = ['Trái trên', 'Giữa trên', 'Phải trên', 'Trái dưới', 'Giữa dưới', 'Phải dưới'];
const mobileMedia = matchMedia('(pointer: coarse) and (max-width: 1100px)');
const gaming = () => document.documentElement.classList.contains('mobile-game');
type InstallPrompt = { prompt(): Promise<unknown> };
let installPrompt: InstallPrompt | undefined;
window.addEventListener('beforeinstallprompt', event => {
  if (!('prompt' in event) || typeof event.prompt !== 'function') return;
  event.preventDefault();
  installPrompt = event as InstallPrompt;
});
type Prefs = { quality: Quality; volume: number; guide: boolean; distance: number; height: number; name: string; mode: Mode; level: number };
type RecordMatch = { time: number; mode: Mode; level: number; won: boolean; scores: [number, number]; online?: boolean };
const defaults: Prefs & { warmup: boolean; warmSpeed: number; touchSensitivity: number } = { warmup: true, warmSpeed: 1, touchSensitivity: 1, quality: mobileMedia.matches ? 'medium' : 'high',
  volume: .58, guide: true, distance: 1.44, height: .45, name: 'Bạn', mode: 'eight', level: 1 };
function read<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback; } catch { return fallback; }
}
function write(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Private or restricted storage. */ }
}
let prefs = { ...defaults, ...read<Partial<typeof defaults>>('md-options-v1', {}) };
let appearance = appearanceFrom(read('md-appearance-v1', original));
let avatar = read<string>('md-avatar-v1', '');
let lobbyActive = true;
let hasMatch = false;
let matchGoal = carom(prefs.mode) ? MODES[prefs.mode].target : 1;
let rackWins: [number, number] = [0, 0];
const moreRacks = () => !onlineMatch && !practice && !carom(mode) && game.state.winner !== null &&
  rackWins[game.state.winner] < matchGoal;
if (!Object.hasOwn(MODES, prefs.mode)) prefs.mode = defaults.mode;
if (!Number.isInteger(prefs.level) || !LEVELS[prefs.level]) prefs.level = defaults.level;
if (!['low', 'medium', 'high'].includes(prefs.quality)) prefs.quality = defaults.quality;
let history = read<RecordMatch[]>('md-history-v1', []);
if (!Array.isArray(history)) history = [];
let game = newTable(prefs.mode);
let practice = false;
let practicePoints = 0;
let practicePlacement = false;
let placementDrag: { pointer: number; preview: PlacementPreview | null } | null = null;
let scene: Scene | undefined;
let mode = prefs.mode;
let level = prefs.level;
let view: View = 'aim';
let preferredView: Exclude<View, 'follow'> = 'aim';
let suspended = false;
let manualPause = false;
let called: Call = null;
let push = false;
let aim = { angle: 0, side: 0, vertical: 0, elevation: .035 };
let before: Ball[] = [];
let events: Event[] = [];
let rolling = false;
let accumulator = 0;
let last = performance.now();
let messageTime = 0;
let previousStepXZ = new Float64Array(0);
let havePreviousStep = false;
let shotAnimation: { shot: Shot; elapsed: number; duration: number; start: number } | null = null;
let aiAim: { plan: Plan; elapsed: number; from: number } | null = null;
let token = 0;
let aiRequested = false;
let worker: Worker | undefined;
let renderLost = false;
let pendingBreakDialog = false;
const paused = () => lobbyActive || dialog.open || manualPause || suspended || renderLost;
let onlineMatch = false;
let networkReplay: { replay: Replay; lastFrame: number; elapsed?: number; renderedAt?: number } | null = null;
let onlineAim: { shot: Shot; warm: boolean; speed: number } | undefined;
let netPending = false;
let nextAimPacket = 0;
let lastAimPacket = '';
let recordedResult = false;
const online = new Online(networkUpdate);
const isHuman = () => onlineMatch ? game.state.turn === online.session?.seat : practice || game.state.turn === 0;
const cue = () => game.balls.find(b => b.id === cueId(game.state))!;
const isBusy = () => Boolean(rolling || shotAnimation);
const placing = () => isHuman() && (!onlineMatch || networkReady()) && Boolean(game.state.placement || practicePlacement);
const kitchenOnly = () => game.state.placement === 'kitchen';
const ready = () => Boolean(scene && !paused() && !isBusy() && isHuman() && game.state.winner === null && (!onlineMatch || networkReady()) &&
  !game.state.breakChoice && !placing());
const save = () => write('md-options-v1', prefs);
function tell(text: string, duration = 3.4) {
  const el = $('table-message');
  el.textContent = text; el.hidden = !text;
  messageTime = duration;
}

function updatePower(value: number) {
  const pct = Math.round(value * 100);
  $('power-fill').style.height = pct + '%';
  $('power-grip').style.top = pct + '%';
  $('power-value').firstChild!.textContent = String(pct);
  slider.setAttribute('aria-valuenow', String(pct));
}
const power = new PullPower(updatePower, value => {
  if (ready()) beginShot({ ...aim, power: value });
});

function newMatch(nextMode: Mode, nextLevel: number, training: boolean, goal = carom(nextMode) ? MODES[nextMode].target : 1, keepSeries = false) {
  if (onlineMatch && !confirm('Rời trận online đang chơi?')) return;
  if (onlineMatch) { online.leave(); onlineMatch = false; networkReplay = null; }
  worker?.terminate(); worker = undefined; token++; aiRequested = false;
  game = newTable(nextMode);
  mode = nextMode; level = nextLevel; practice = training;
  matchGoal = goal;
  if (!keepSeries) rackWins = [0, 0];
  hasMatch = true;
  showLobby(false);
  practicePoints = 0; practicePlacement = false; placementDrag = null; rolling = false;
  shotAnimation = aiAim = null; pendingBreakDialog = false;
  push = false; called = null; manualPause = false; accumulator = 0;
  power.cancel();
  prefs.mode = mode; prefs.level = level; save();
  ensureScene();
  scene?.reset(game.table, game.balls);
  startTurnView(); tell('');
  sync();
}

function setAim() {
  const c = cue();
  const legal = targets(game.state, game.balls);
  let b = active(game.balls).filter(b => legal.includes(b.id))
    .sort((a, b) => Math.hypot(a.x - c.x, a.z - c.z) - Math.hypot(b.x - c.x, b.z - c.z))[0];
  if (game.state.opening) b = game.balls.find(b => b.id === 1) ?? b;
  aim = { angle: b ? Math.atan2(b.z - c.z, b.x - c.x) : 0, side: 0, vertical: 0, elevation: .035 };
  updateSpin();
}

function setView(v: View) {
  view = v;
  const label = { aim: 'Góc ngắm', top: 'Toàn bàn', follow: 'Theo bi' }[v];
  $('camera-label').textContent = label;
  btn('camera').setAttribute('aria-label', label + ' · Đổi góc nhìn');
}

function followShot() {
  if (preferredView !== 'top') setView('follow');
}

function gamingLayout() {
  const wasGaming = gaming();
  document.documentElement.classList.toggle('mobile-game', mobileMedia.matches && !lobbyActive);
  if (wasGaming !== gaming()) scene?.snapView();
  scene?.mobileLayout(gaming());
}
mobileMedia.addEventListener('change', gamingLayout);

function showLobby(show: boolean) {
  lobbyActive = show;
  document.body.classList.toggle('at-lobby', show);
  document.documentElement.classList.toggle('in-match', !show);
  $('lobby').hidden = !show;
  $('arena').hidden = show;
  btn('lobby-resume').hidden = !hasMatch;
  gamingLayout();
  if (!show) scene?.snapView();
}

function startTurnView() {
  setAim();
  setView(placing() ? 'top' : preferredView);
  if (placing()) scene?.snapView();
}

function placementStatus() {
  const draft = placementDrag?.preview;
  const dot = $('turn-dot');
  dot.classList.toggle('invalid', draft?.valid === false);
  btn('place-confirm').disabled = Boolean(placementDrag);
  if (placing() && !paused() && !game.state.breakChoice) {
    const text = draft ? draft.valid ? 'Vị trí hợp lệ' : 'Vị trí không hợp lệ' : 'Chọn vị trí bi chủ';
    if ($('turn-text').textContent !== text) $('turn-text').textContent = text;
  }
}

function renderAvatar(id: string, name: string, photo = '') {
  const icon = $(id);
  const initial = Array.from(name.trim())[0]?.toLocaleUpperCase('vi-VN') || '8';
  const validPhoto = /^data:image\/(?:png|jpeg|webp);base64,/.test(photo);
  const existing = icon.firstElementChild;
  if (validPhoto) {
    if (existing instanceof HTMLImageElement && existing.getAttribute('src') === photo) return;
    const image = new Image();
    image.src = photo;
    image.alt = '';
    icon.replaceChildren(image);
  } else if (icon.textContent !== initial) icon.textContent = initial;
}

function sync() {
  const state = game.state;
  const c = cueId(state);
  const human = isHuman();
  const winner = state.winner;
  const busy = isBusy();
  const positioning = placing() && !state.breakChoice;
  $('arena').classList.toggle('placing', Boolean(state.placement || practicePlacement) && !state.breakChoice && !busy);
  $('arena').dataset.mode = mode;
  $('arena').dataset.online = String(onlineMatch);
  const firstName = onlineMatch ? online.state?.players[0]?.name ?? 'Người chơi 1' : prefs.name;
  const secondName = onlineMatch ? online.state?.players[1]?.name ?? 'Người chơi 2' : 'AI';
  const localSeat = onlineMatch ? online.session?.seat : 0;
  $('human-name').textContent = firstName;
  $('ai-name').textContent = secondName;
  renderAvatar('human-avatar', firstName, localSeat === 0 ? avatar : '');
  renderAvatar('rival-avatar', secondName, localSeat === 1 ? avatar : '');
  const series = !onlineMatch && !practice && !carom(mode) && matchGoal > 1;
  $('human-score').textContent = String(practice ? practicePoints : series ? rackWins[0] : state.scores[0]);
  $('ai-score').textContent = String(series ? rackWins[1] : state.scores[1]);
  $('rival-card').hidden = practice; ($('rival-card').previousElementSibling as HTMLElement).hidden = practice;
  $('human-card').classList.toggle('current', onlineMatch ? state.turn === 0 : human);
  $('rival-card').classList.toggle('current', onlineMatch ? state.turn === 1 : !human);
  $('turn-dot').classList.toggle('waiting', !human || busy);
  const note = onlineMatch && !online.connected ? 'Đang kết nối lại' :
    onlineMatch && online.state?.players.some(player => !player?.online) && online.state.winner === null ? 'Chờ đối thủ kết nối lại' :
    manualPause ? 'Đang tạm dừng' : winner !== null ? (winner === (onlineMatch ? online.session?.seat : 0) ? 'Bạn thắng' : onlineMatch ? 'Đối thủ thắng' : 'AI thắng') :
    rolling ? 'Bi đang lăn' : shotAnimation ? 'Đang thực hiện cú đánh' : !human ? (onlineMatch ? 'Lượt đối thủ' : 'AI đang chọn cú đánh') :
    state.breakChoice ? 'Chọn cách tiếp tục' :
    state.placement || practicePlacement ? 'Chọn vị trí bi chủ' : practice ? 'Luyện tập' : 'Lượt của bạn';
  if ($('turn-text').textContent !== note) $('turn-text').textContent = note;
  const canShoot = ready();
  $('arena').classList.toggle('controls-locked', !canShoot);
  slider.setAttribute('aria-disabled', String(!canShoot));
  btn('spin').disabled = !canShoot;
  btn('camera').disabled = positioning;
  viewport.classList.toggle('placing', positioning);
  const allowed = targets(state, game.balls);
  btn('call').hidden = !(human && !busy && !positioning && winner === null && mode === 'eight' && !state.opening && !practice);
  btn('call').textContent = called === 'safety' ? 'Đánh an toàn' : called ? 'Bi ' + called.ball + ' · ' + names[called.pocket].toLowerCase() :
    allowed.includes(8) ? 'Gọi lỗ bi 8' : 'Gọi lỗ';
  btn('push').hidden = !(human && !busy && state.pushAvailable && !practice);
  btn('push').setAttribute('aria-pressed', String(push));
  btn('push-return').hidden = !(human && !busy && state.pushReturn && !practice);
  btn('place-confirm').hidden = !positioning || busy;
  let label = 'Bàn mở';
  if (mode === 'nine') {
    label = allowed.length ? 'Bi mục tiêu · ' + allowed[0] : 'Bàn mở';
    if (state.fouls[state.turn] === 2) label += ' · 2 lỗi';
  } else if (carom(mode)) label = mode === 'libre' ? 'Chạm cả hai bi' : 'Đủ 3 băng';
  else if (state.groups[state.turn]) {
    label = allowed.includes(8) ? 'Bi mục tiêu · 8' : state.groups[state.turn] === 'solids' ? 'Bi trơn' : 'Bi sọc';
  }
  const eightTarget = mode === 'eight' && state.groups[state.turn] && allowed.includes(8);
  const target = !positioning && (mode === 'nine' || eightTarget) ? allowed[0] : undefined;
  const badge = $('target-ball');
  badge.hidden = target === undefined;
  if (target !== undefined) {
    badge.textContent = String(target);
    badge.style.setProperty('--target-color', ballColor(target, true));
  }
  $('target-label').textContent = positioning ? (kitchenOnly() ? 'Sau vạch đề ba' : 'Đặt bi cái') : label;
  viewport.dataset.cue = String(c);
  placementStatus();
}

function finish() {
  rolling = false; accumulator = 0;
  const outcome = judge(game.state, before, events, called, push, game.balls, matchGoal);
  if (practice) {
    const c = cueId(game.state);
    practicePoints += carom(mode) ? outcome.point : events.filter(e => e.kind === 'pocket' && e.id !== c).length;
    if (carom(mode)) applyOutcome(outcome, game.balls, game.table);
    if (cue().state !== 'table') spot(game.balls, game.table, c, -game.table.x / 2, 0);
    game.state.opening = false;
    game.state.libreInside = outcome.next.libreInside;
    if (outcome.foul && carom(mode)) tell(outcome.foul);
    else if (outcome.point) tell('+1 điểm');
  } else {
    game.state = outcome.next;
    applyOutcome(outcome, game.balls, game.table);
    if (outcome.foul && placing()) tell('Đối thủ phạm lỗi – Bạn được quyền đặt bi cái', Infinity);
    else tell(outcome.foul ? 'Phạm lỗi · ' + outcome.foul : outcome.message);
  }
  called = null; push = false; aiRequested = false;
  startTurnView(); sync();
  if (game.state.breakChoice) {
    if (isHuman()) breakMenu();
    else resolveBreak(game.state.breakChoice === 'weak' ? 'rerack' : 'keep');
  }
  if (!practice && game.state.winner !== null) {
    const won = game.state.winner === 0;
    if (!carom(mode)) {
      rackWins[game.state.winner]++;
      sync();
      if (rackWins[game.state.winner] < matchGoal) {
        show(won ? 'Bạn thắng ván này' : 'AI thắng ván này', '<p>Tỷ số ' + rackWins.join('–') +
          '</p><div class="dialog-actions"><button class="button primary" id="ai-next-rack">Ván tiếp theo</button></div>');
        btn('ai-next-rack').onclick = () => { dialog.close(); newMatch(mode, level, false, matchGoal, true); };
        return;
      }
    }
    history.unshift({ time: Date.now(), mode, level, won, scores: carom(mode) ? [...game.state.scores] : [...rackWins] });
    history = history.slice(0, 100);
    write('md-history-v1', history);
    show(won ? 'Bạn thắng!' : 'Đối thủ AI thắng', `<p>${outcome.message}</p>
      <div class="dialog-actions"><button class="button" id="view-table">Xem bàn</button><button class="button primary" id="replay">Chơi lại</button></div>`);
    btn('view-table').onclick = () => dialog.close();
    btn('replay').onclick = () => { dialog.close(); newMatch(mode, level, false, matchGoal); };
  }
}

function resolveBreak(choice: 'keep' | 'rerack' | 'return' | 'position') {
  if (onlineMatch) { sendOnline('break', { choice }); pendingBreakDialog = false; return; }
  const state = game.state;
  if (!state.breakChoice) return;
  state.breakChoice = null;
  pendingBreakDialog = false;
  if (choice === 'rerack' || choice === 'return') {
    const turn = choice === 'return' ? opponent(state.turn) : state.turn;
    game = newTable(mode);
    game.state.turn = turn;
    scene?.reset(game.table, game.balls);
    tell('Đã xếp lại bi để phá');
  } else {
    if (choice === 'position') { state.placement = null; tell(''); }
    if (state.placement) spot(game.balls, game.table, cueId(state), -game.table.x / 2 - .11, 0, true);
  }
  aiRequested = false;
  startTurnView(); sync();
}

function breakMenu() {
  const choice = game.state.breakChoice;
  const keep = choice === 'black' ? 'Đặt lại bi 8 và đánh tiếp' : choice === 'black-foul' || choice === 'foul' ?
    'Đặt bi chủ sau vạch' : 'Chấp nhận thế bi';
  const rerack = choice !== 'foul' ? '<button class="button" id="break-rerack">Xếp lại và phá</button>' : '';
  const other = choice === 'weak' ? '<button class="button" id="break-return">Để đối thủ phá lại</button>' :
    choice === 'foul' ? '<button class="button" id="break-position">Chấp nhận thế bi</button>' : '';
  pendingBreakDialog = true;
  show(choice === 'black' ? 'Bi 8 vào lỗ khi phá' : 'Xử lý cú phá', `<div class="dialog-actions">
    ${other}${rerack}<button class="button primary" id="break-keep">${keep}</button></div>`);
  const select = (id: string, value: Parameters<typeof resolveBreak>[0]) => {
    const button = btn(id);
    if (button) button.onclick = () => { resolveBreak(value); dialog.close(); };
  };
  select('break-keep', 'keep'); select('break-rerack', 'rerack'); select('break-return', 'return'); select('break-position', 'position');
}

function beginShot(shot: Shot) {
  if (onlineMatch) { sendOnline('shot', { shot, called, push }); return; }
  shot = fitCue(cue(), shot, game.table, game.balls);
  called ??= automaticCall(game.state, game.balls, game.table, shot);
  before = game.balls.map(b => ({ ...b }));
  game.state.placement = null;
  game.state.pushReturn = false;
  events = [];
  shotAnimation = { shot, elapsed: 0, duration: .052 + .065 * shot.power, start: .032 + shot.power * .20 };
  aim = { ...shot };
  sync();
}

function aiFallback() {
  if (game.state.placement && (cue().state !== 'table' ||
    !canPlace(game.balls, game.table, cueId(game.state), cue().x, cue().z, kitchenOnly()))) {
    spot(game.balls, game.table, cueId(game.state), -game.table.x * .75, 0, kitchenOnly());
  }
  const c = cue();
  const possible = targets(game.state, game.balls);
  const b = game.balls.find(b => possible.includes(b.id) && (!game.state.opening || b.id === 1));
  const angle = b ? Math.atan2(b.z - c.z, b.x - c.x) : 0;
  stagePlan({ shot: { angle, power: game.state.opening ? .87 : .49, side: 0, vertical: 0, elevation: .03 }, called: null });
}
function stagePlan(plan: Plan) {
  if (isHuman() || isBusy() || game.state.winner !== null) return;
  if (plan.returnPush && game.state.pushReturn) {
    returnPush();
    return;
  }
  if (game.state.placement) {
    if (plan.position && !place(game.balls, game.table, cueId(game.state), plan.position.x, plan.position.z, kitchenOnly())) {
      aiFallback();
      return;
    }
    if (cue().state !== 'table' || !canPlace(game.balls, game.table, cueId(game.state), cue().x, cue().z, kitchenOnly())) return;
  }
  called = plan.called; push = false;
  aiAim = { plan, elapsed: 0, from: aim.angle };
  if (preferredView !== 'top') setView('aim');
}
function requestAI() {
  if (aiRequested || isHuman() || paused() || isBusy() || game.state.winner !== null) return;
  aiRequested = true;
  if (!worker) {
    try {
      worker = new Worker(new URL('./ai.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (e: MessageEvent<{ token: number; plan: Plan }>) => {
        if (e.data.token === token) stagePlan(e.data.plan);
      };
      worker.onerror = event => {
        event.preventDefault(); worker?.terminate(); worker = undefined; aiFallback();
      };
    } catch { aiFallback(); return; }
  }
  worker.postMessage({ token, state: game.state, balls: game.balls, level });
}
function returnPush() {
  if (onlineMatch) { sendOnline('return'); return; }
  game.state.turn = opponent(game.state.turn);
  game.state.pushReturn = false;
  called = null; push = false; aiRequested = false; aiAim = null;
  setAim(); sync(); tell('Đã trả lượt sau push-out');
}

function frame(now: number) {
  requestAnimationFrame(frame);
  const elapsed = (now - last) / 1000;
  const dt = Math.min(.12, elapsed);
  last = now;
  if (!scene || lobbyActive || document.hidden || renderLost) return;
  if (onlineMatch) renderNetwork(dt, now);
  if (!paused() && !onlineMatch) {
    if (messageTime > 0 && (messageTime -= dt) <= 0) $('table-message').hidden = true;
    if (aiAim) {
      const { plan, from } = aiAim;
      aiAim.elapsed += dt;
      const delta = Math.atan2(Math.sin(plan.shot.angle - from), Math.cos(plan.shot.angle - from));
      aim = { ...plan.shot, angle: from + delta * Math.min(1, aiAim.elapsed / .43) };
      if (aiAim.elapsed >= .68) { aiAim = null; beginShot(plan.shot); }
    }
    if (shotAnimation) {
      shotAnimation.elapsed += dt;
      if (shotAnimation.elapsed >= shotAnimation.duration) {
        const b = cue();
        const contact = strike(b, shotAnimation.shot, game.table);
        sound.play(contact.miscue ? 'miscue' : 'cue', contact.strength, scene.pan(b.x, b.z));
        shotAnimation = null;
        rolling = true;
        havePreviousStep = false;
        followShot();
        sync();
      }
    }
    if (rolling) {
      accumulator += dt;
      let delay = 0;
      if (previousStepXZ.length !== game.balls.length * 2) previousStepXZ = new Float64Array(game.balls.length * 2);
      while (accumulator >= STEP) {
        for (let i = 0; i < game.balls.length; i++) {
          previousStepXZ[i * 2] = game.balls[i].x;
          previousStepXZ[i * 2 + 1] = game.balls[i].z;
        }
        havePreviousStep = true;
        step(game.balls, game.table, e => {
          events.push(e);
          if (e.kind === 'ball' || e.kind === 'rail' || e.kind === 'pocket') {
            const a = game.balls.find(b => b.id === e.id);
            const b = e.kind === 'ball' ? game.balls.find(b => b.id === e.other) : undefined;
            const p = e.kind === 'pocket' ? game.table.pockets[e.other ?? -1] : undefined;
            const x = p?.x ?? (a && b ? (a.x + b.x) / 2 : a?.x ?? 0);
            const z = p?.z ?? (a && b ? (a.z + b.z) / 2 : a?.z ?? 0);
            sound.play(e.kind, e.strength, scene!.pan(x, z), e.id + ':' + (e.other ?? ''), Math.min(.032, delay));
          }
        });
        scene.roll(game.balls, STEP);
        accumulator -= STEP;
        delay += STEP;
        if (!moving(game.balls, game.table)) { finish(); break; }
      }
    }
    requestAI();
  }
  const remote = onlineMatch && !isHuman() ? onlineAim : undefined;
  const pull = remote?.shot.power ?? power.value;
  const warm = remote ? remote.warm : prefs.warmup;
  const rhythm = remote?.speed ?? Math.min(2, Math.max(.5, prefs.warmSpeed));
  const idleStroke = warm && !power.dragging && pull === 0 && !paused() ? .021 * (1 - Math.cos(now * .020 * rhythm)) / 2 : 0;
  const animated = shotAnimation ? shotAnimation.start * (1 - (shotAnimation.elapsed / shotAnimation.duration) ** 2) :
    aiAim ? .032 + (prefs.warmup && aiAim.elapsed < .61 ? .018 * (1 - Math.cos(aiAim.elapsed / .61 * Math.PI * 6)) / 2 : 0) :
    .032 + pull * .20 + idleStroke;
  const positioning = placing() && !game.state.breakChoice;
  const preview = positioning ? placementDrag?.preview ?? { x: cue().x, z: cue().z, kitchen: kitchenOnly(), valid: true } : null;
  const showCue = !rolling && game.state.winner === null && cue().state === 'table' && !placing() &&
    (!game.state.placement || aiAim !== null);
  const sample = view === 'follow' && !onlineMatch && rolling && havePreviousStep
    ? { previous: previousStepXZ, blend: accumulator / STEP } : undefined;
  const requested = { ...(remote?.shot ?? aim), power: pull };
  const visualShot = shotAnimation?.shot ?? (showCue ? fitCue(cue(), requested, game.table, game.balls) : requested);
  scene.render(game.balls, cue(), visualShot, view, prefs.distance, prefs.height, dt,
    showCue, prefs.guide && !shotAnimation && isHuman() && !game.state.placement && !practicePlacement,
    animated, called && called !== 'safety' ? called.pocket : null, sample, preview, Math.min(.25, elapsed));
}

function show(title: string, content: string) {
  power.cancel(); dragging.clear(); placementDrag = null;
  $('dialog-title').textContent = title;
  body.innerHTML = content;
  if (!dialog.open) dialog.showModal();
  sync();
}

function networkReady() {
  const state = online.state;
  return online.connected && !netPending && !!state && state.winner === null &&
    state.busyUntil <= online.now && state.players.every(player => player?.online);
}

function sendOnline(type: string, data: Record<string, unknown> = {}) {
  if (netPending || !online.connected) return;
  netPending = online.send(type, data);
  sync();
}

function applyNetworkState(state: RoomState) {
  if (!state.match) return;
  const fresh = !onlineMatch || mode !== state.mode;
  const placementConfirmed = game.state.placement && !state.match.state.placement &&
    game.state.turn === state.match.state.turn && state.match.state.turn === online.session?.seat;
  const turnChanged = fresh || game.state.turn !== state.match.state.turn ||
    game.state.placement !== state.match.state.placement || game.state.opening !== state.match.state.opening;
  if (fresh) {
    worker?.terminate(); worker = undefined; token++;
    onlineMatch = true; practice = false; practicePlacement = false; manualPause = false;
    shotAnimation = aiAim = null; power.cancel(); recordedResult = false;
    hasMatch = true;
    showLobby(false);
  }
  mode = state.mode;
  game = structuredClone(state.match);
  ensureScene();
  if (state.winner !== null) game.state.winner = state.winner;
  if (fresh || turnChanged && game.state.opening) scene?.reset(game.table, game.balls);
  if (turnChanged) {
    placementDrag = null; push = false; called = null; onlineAim = undefined;
    lastAimPacket = '';
    if (fresh || placing() || placementConfirmed) startTurnView();
    else setAim();
  }
  if (state.message) tell(state.message);
  if (isHuman() && game.state.breakChoice && !pendingBreakDialog) breakMenu();
  if (state.winner !== null && !recordedResult) {
    recordedResult = true;
    const scores = carom(mode) ? game.state.scores : state.wins;
    history = [{ time: Date.now(), mode, level, won: state.winner === online.session?.seat, scores, online: true }, ...history].slice(0, 100);
    write('md-history-v1', history);
    onlineMenu();
  } else if (state.winner === null && game.state.winner !== null && online.session?.seat === 0) {
    onlineMenu();
  }
  sync();
}

function networkUpdate(packet?: OnlinePacket) {
  if (packet?.type === 'replay') {
    networkReplay = { replay: packet.replay, lastFrame: -1 };
    netPending = false;
    rolling = true;
    if (online.now - packet.replay.started < 300) {
      sound.play(packet.cueHit.miscue ? 'miscue' : 'cue', packet.cueHit.strength, scene?.pan(cue().x, cue().z) ?? 0);
    }
    followShot();
    called = null; push = false;
    sync();
    return;
  }
  if (packet?.type === 'aim') { onlineAim = packet; return; }
  if (packet?.type === 'emoji') { tell((online.state?.players[packet.seat]?.name ?? '') + ' ' + packet.value); return; }
  if (packet?.type === 'error') {
    netPending = false;
    if ($('online-note')) $('online-note').textContent = packet.message;
    else tell(packet.message);
    if (onlineMatch) {
      if (!rolling && online.state?.match && game.state.turn === online.session?.seat && game.state.placement)
        game.balls = structuredClone(online.state.match.balls);
      sync();
    }
    return;
  }
  if (packet?.type === 'state') {
    netPending = false;
    if (!packet.match && onlineMatch) {
      onlineMatch = false; recordedResult = false; networkReplay = null; rolling = false;
    }
    if (packet.match && (!networkReplay || !onlineMatch)) {
      const wasLobby = document.activeElement?.closest('#online-lobby') || $('online-lobby');
      if (wasLobby && packet.winner === null && !onlineMatch) dialog.close();
      applyNetworkState(packet);
    }
    if (dialog.open && ($('online-lobby') || $('online-entry')) || !packet.match) onlineMenu();
  } else if (packet?.type === 'pong') {
    if ($('online-link')) $('online-link').textContent = `WSS · ${online.latency} ms`;
  } else if (!packet) {
    netPending = false;
    if ($('online-note')) $('online-note').textContent = 'Mất kết nối. Đang thử kết nối lại nếu còn phiên.';
    if (onlineMatch) sync();
  }
}

function renderNetwork(dt: number, now: number) {
  if (networkReplay) {
    const { replay } = networkReplay;
    const serverElapsed = online.now - replay.started;
    const frameMs = networkReplay.renderedAt === undefined ? 0 : now - networkReplay.renderedAt;
    networkReplay.renderedAt = now;
    const predicted = (networkReplay.elapsed ?? serverElapsed - frameMs) + frameMs;
    // Nudge playback toward the server clock without jumping when latency estimates change.
    networkReplay.elapsed = predicted + Math.max(-frameMs * .15, Math.min(frameMs * .15, (serverElapsed - predicted) * .12));
    const time = networkReplay.elapsed / replay.interval;
    if (time >= replay.frames.length) {
      networkReplay = null; rolling = false;
      if (online.state) {
        applyNetworkState(online.state);
        if (!placing()) setView(preferredView);
      }
    } else if (time >= 0) {
      const tick = Math.floor(time);
      const a = replay.frames[tick], b = replay.frames[Math.min(tick + 1, replay.frames.length - 1)];
      game.balls = a.map((ball, i) => ({
        ...ball, x: ball.x + (b[i].x - ball.x) * (time - tick),
        y: ball.y + (b[i].y - ball.y) * (time - tick),
        vx: ball.vx + (b[i].vx - ball.vx) * (time - tick),
        vz: ball.vz + (b[i].vz - ball.vz) * (time - tick), z: ball.z + (b[i].z - ball.z) * (time - tick),
      }));
      scene?.roll(game.balls, dt);
      for (const { frame, event } of replay.impacts) if (frame > networkReplay.lastFrame && frame <= tick && tick - frame <= 3) {
        const ball = game.balls.find(ball => ball.id === event.id);
        if (event.kind === 'rail' || event.kind === 'ball' || event.kind === 'pocket')
          sound.play(event.kind, event.strength, ball ? scene!.pan(ball.x, ball.z) : 0, String(event.id));
      }
      networkReplay.lastFrame = tick;
    }
    return;
  }
  if (online.state && !online.connected) return;
  if (isHuman() && networkReady() && !placing() && !paused() && now >= nextAimPacket) {
    nextAimPacket = now + 100;
    const shot = { ...aim, power: power.value };
    const packet = JSON.stringify([shot, prefs.warmup, prefs.warmSpeed]);
    if (packet !== lastAimPacket) {
      lastAimPacket = packet;
      online.send('aim', { shot, warm: prefs.warmup, speed: prefs.warmSpeed });
    }
  }
}

function onlineMenu() {
  const state = online.state, session = online.session;
  const modeOptions = Object.entries(MODES).map(([id, value]) => '<option value="' + id + '">' + value.full + '</option>').join('');
  if (!state || !session) {
    show('Chơi online', `<form id="online-entry"><div class="form-grid">
      <label>Tên hiển thị<input id="online-name" maxlength="23" required></label>
      <label>Mã phòng<input id="online-code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6"></label>
      <label>Chế độ<select id="online-mode">${modeOptions}</select></label>
      <label>Số ván thắng / điểm đích<input id="online-goal" type="number" min="1" max="100" value="1" required></label></div>
      <p id="online-note" role="status"></p><div class="dialog-actions">
      <button class="button" id="online-join" type="button">Tham gia</button>
      <button class="button primary" type="submit">Tạo phòng</button>
      <button class="button" id="online-home" type="button">Về sảnh</button></div></form>`);
    const name = $<HTMLInputElement>('online-name'), code = $<HTMLInputElement>('online-code');
    name.value = prefs.name;
    const invite = new URL(location.href).searchParams.get('room') ?? '';
    if (/^\d{6}$/.test(invite)) code.value = invite;
    const connect = (join: boolean) => {
      if (!name.reportValidity() || !name.value.trim()) return;
      if (join && !/^\d{6}$/.test(code.value.trim())) { $('online-note').textContent = 'Nhập mã phòng 6 chữ số'; return; }
      const mode = $<HTMLSelectElement>('online-mode').value as Mode;
      const goal = $<HTMLInputElement>('online-goal').valueAsNumber;
      if (!join && (!Number.isInteger(goal) || goal < 1 || goal > (carom(mode) ? 100 : 9))) {
        $('online-note').textContent = carom(mode) ? 'Chọn từ 1 đến 100 điểm' : 'Chọn từ 1 đến 9 ván thắng'; return;
      }
      try {
        $('online-note').textContent = 'Đang kết nối máy chủ…';
        online.start(join ? { name: name.value, code: code.value.trim() } : { name: name.value, mode, goal });
      } catch (error) { $('online-note').textContent = String((error as Error).message); }
    };
    $('online-entry').onsubmit = event => { event.preventDefault(); connect(false); };
    btn('online-join').onclick = () => connect(true);
    btn('online-home').onclick = () => { dialog.close(); if (!onlineMatch) showLobby(true); };
    return;
  }
  show('Phòng ' + state.code, `<div id="online-lobby">
    <p id="online-link"></p><p id="online-players"></p><p id="online-summary"></p><p id="online-note" role="status"></p>
    ${session.seat === 0 && !state.match ? `<div class="form-grid"><label>Chế độ<select id="online-mode">${modeOptions}</select></label>
    <label>Số ván thắng / điểm đích<input id="online-goal" type="number" min="1" max="100"></label></div>` : ''}
    <div class="dialog-actions"><button class="button" id="online-copy">Sao chép mã</button><button class="button" id="online-invite">Sao chép link mời</button>
    <button class="button" id="online-ready"></button><button class="button primary" id="online-start">Bắt đầu</button>
    <button class="button" id="online-rack">Ván tiếp</button><button class="button" id="online-claim">Kết thúc do mất kết nối</button>
    <button class="button" id="online-leave">Rời phòng · Về sảnh</button></div>
    <div class="dialog-actions">${['👍','👏','🎱','😄'].map((emoji, i) => '<button class="button" id="online-emoji-' + i + '">' + emoji + '</button>').join('')}</div></div>`);
  $('online-link').textContent = online.connected ? `WSS · ${online.latency} ms` : 'Đang kết nối lại';
  $('online-players').textContent = state.players.map((p, i) => p ? p.name + (p.online ? p.ready ? ' · Sẵn sàng' : ' · Đã kết nối' :
    ` · Mất kết nối đến ${new Date(p.deadline).toLocaleTimeString('vi-VN')}`) : 'Chờ người chơi ' + (i + 1)).join(' | ');
  $('online-summary').textContent = `${MODES[state.mode].name} · Đích ${state.goal} ${carom(state.mode) ? 'điểm' : 'ván thắng'} · ${state.wins.join('–')}` +
    (state.winner === null ? '' : ' · Thắng: ' + (state.players[state.winner]?.name ?? 'Người chơi ' + (state.winner + 1)));
  $('online-note').textContent = state.match ? state.stats.map((stat, i) =>
    `${state.players[i]?.name ?? i + 1}: ${stat.shots} cú, ${stat.fouls} lỗi, ${stat.potted} bi vào lỗ`).join(' | ') : '';
  const opponentPlayer = state.players[session.seat === 0 ? 1 : 0];
  const changeMode = $<HTMLSelectElement>('online-mode');
  if (changeMode) {
    const goal = $<HTMLInputElement>('online-goal');
    changeMode.value = state.mode; goal.value = String(state.goal);
    const change = () => online.send('configure', { mode: changeMode.value, goal: goal.valueAsNumber });
    changeMode.onchange = goal.onchange = change;
  }
  btn('online-ready').hidden = Boolean(state.match && state.winner === null);
  btn('online-ready').textContent = state.winner !== null ? 'Tái đấu' : state.players[session.seat]?.ready ? 'Hủy sẵn sàng' : 'Sẵn sàng';
  btn('online-ready').onclick = () => online.send(state.winner !== null ? 'rematch' : 'ready', { value: !state.players[session.seat]?.ready });
  btn('online-start').hidden = Boolean(state.match) || session.seat !== 0;
  btn('online-start').disabled = !state.players.every(p => p?.ready && p.online);
  btn('online-start').onclick = () => online.send('start');
  btn('online-rack').hidden = !state.match || state.match.state.winner === null || state.winner !== null || session.seat !== 0;
  btn('online-rack').onclick = () => online.send('rack');
  btn('online-claim').hidden = !state.match || state.winner !== null || !opponentPlayer?.deadline;
  btn('online-claim').onclick = () => online.send('claim');
  const copy = async (value: string) => {
    try { await navigator.clipboard.writeText(value); $('online-note').textContent = 'Đã sao chép'; }
    catch { $('online-note').textContent = value; }
  };
  btn('online-copy').onclick = () => void copy(state.code);
  btn('online-invite').onclick = () => { const url = new URL(location.href); url.searchParams.set('room', state.code); void copy(url.href); };
  btn('online-leave').onclick = () => leaveOnline();
  ['👍','👏','🎱','😄'].forEach((value, i) => { btn('online-emoji-' + i).onclick = () => online.send('emoji', { value }); });
}

function leaveOnline() {
  if (onlineMatch && online.state?.winner === null && !confirm('Rời trận online và về sảnh?')) return;
  online.leave(); onlineMatch = false; netPending = false; networkReplay = null;
  hasMatch = false; rolling = false; pendingBreakDialog = false;
  dialog.close(); showLobby(true); sync();
}
btn('dialog-close').onclick = () => dialog.close();
dialog.addEventListener('close', () => {
  if (pendingBreakDialog) resolveBreak('keep');
  if (manualPause) manualPause = false;
  sync();
});

function startMenu(selected = mode, trainingOnly = false) {
  show(trainingOnly ? 'Chọn bàn luyện tập' : 'Thi đấu với AI', `<form id="start-form">
    <div class="form-grid"><label>Chế độ<select id="select-mode">${Object.entries(MODES).map(([id, m]) =>
      `<option value="${id}" ${selected === id ? 'selected' : ''}>${m.full}</option>`).join('')}</select></label>
    <label ${trainingOnly ? 'hidden' : ''}>Độ khó AI<select id="select-level">${LEVELS.map((l, i) => `<option value="${i}" ${level === i ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label ${trainingOnly ? 'hidden' : ''}><span id="goal-label"></span><input id="ai-goal" type="number" min="1" required></label></div>
    <div class="dialog-actions"><button type="button" class="button" id="online-menu" ${trainingOnly ? 'hidden' : ''}>Chơi online</button>
    <button type="button" class="button" id="training" ${trainingOnly ? 'hidden' : ''}>Luyện tập tự do</button>
    <button type="submit" class="button primary">Bắt đầu</button></div></form>`);
  const selection = $<HTMLSelectElement>('select-mode');
  const goal = $<HTMLInputElement>('ai-goal');
  const setGoal = () => {
    const value = selection.value as Mode;
    $('goal-label').textContent = carom(value) ? 'Điểm mục tiêu' : 'Số ván cần thắng';
    goal.max = carom(value) ? '100' : '9';
    goal.value = String(carom(value) ? MODES[value].target : 1);
  };
  selection.onchange = setGoal;
  setGoal();
  const choose = (training: boolean) => {
    const value = selection.value as Mode;
    const difficulty = Number($<HTMLSelectElement>('select-level').value);
    dialog.close(); newMatch(value, difficulty, training, goal.valueAsNumber);
  };
  $('start-form').onsubmit = event => { event.preventDefault(); choose(trainingOnly); };
  btn('training').onclick = () => choose(true);
  btn('online-menu').onclick = onlineMenu;
}
btn('pause').onclick = () => {
  manualPause = !onlineMatch;
  show(onlineMatch ? 'Menu trận online' : 'Tạm dừng', '<div class="dialog-actions"><button type="button" class="button primary" id="resume">Tiếp tục</button>' +
    '<button type="button" class="button" id="pause-settings">Cài đặt</button>' +
    '<button type="button" class="button" id="guide" aria-pressed="' + prefs.guide + '">Đường ngắm</button>' +
    (practice && !isBusy() ? '<button type="button" class="button" id="practice-reset">Bàn luyện tập</button>' : '') +
    (!onlineMatch ? '<button type="button" class="button" id="new-match">Ván mới</button>' : '') +
    (!mobileMedia.matches && document.fullscreenEnabled ? '<button type="button" class="button" id="fullscreen">Toàn màn hình</button>' : '') +
    (onlineMatch ? '<button type="button" class="button" id="pause-online">Phòng online</button>' :
      '<button type="button" class="button" id="pause-new">' + (moreRacks() ? 'Ván tiếp theo' : 'Chơi lại') + '</button>') +
    '<button type="button" class="button" id="pause-home">Về sảnh chính</button></div>');
  btn('resume').onclick = () => dialog.close();
  btn('pause-settings').onclick = showSettings;
  btn('guide').onclick = () => {
    prefs.guide = !prefs.guide;
    btn('guide').setAttribute('aria-pressed', String(prefs.guide));
    save();
  };
  if (btn('practice-reset')) btn('practice-reset').onclick = practiceMenu;
  if (btn('new-match')) btn('new-match').onclick = () => startMenu();
  if (btn('fullscreen')) btn('fullscreen').onclick = () => {
    const change = document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
    void change.catch(() => {});
  };
  btn('pause-home').onclick = () => { if (onlineMatch) leaveOnline(); else { dialog.close(); showLobby(true); } };
  if (onlineMatch) btn('pause-online').onclick = onlineMenu;
  else btn('pause-new').onclick = () => { dialog.close(); newMatch(mode, level, practice, matchGoal, moreRacks()); };
};
function historyMenu() {
  show('Thành tích', `<p>${history.length} ván · ${history.filter(h => h.won).length} thắng · ${history.filter(h => !h.won).length} thua</p>
  <h3>Lịch sử thi đấu</h3><ul id="history-list" class="history"></ul>`);
  const list = $('history-list');
  if (!history.length) list.textContent = 'Chưa có ván hoàn tất.';
  for (const match of history) {
    const li = document.createElement('li');
    li.textContent = `${match.won ? 'Thắng' : 'Thua'} · ${MODES[match.mode]?.name ?? ''} · ${match.online ? 'Online' : LEVELS[match.level]} · ${match.scores.join('–')}`;
    const date = li.appendChild(document.createElement('time'));
    date.textContent = new Date(match.time).toLocaleDateString('vi-VN');
    list.append(li);
  }
}

const helpMenu = () => show('Hướng dẫn chơi', `<p><strong>Ngắm.</strong> Kéo ngang trên bàn để xoay hướng. Chụm hai ngón hoặc cuộn chuột để chỉnh khoảng cách. Chọn Góc ngắm để đổi camera.</p>
  <p><strong>Đánh.</strong> Kéo thanh lực bên phải xuống rồi thả. Kéo về 0% để hủy. Dùng Ép phê để chọn điểm chạm và góc nâng cơ.</p>
  <p><strong>Bida 8 bi.</strong> Phá bi mở bàn, sau đó chia nhóm trơn hoặc sọc. Bàn nhận diện đường thẳng rõ ràng. Dùng Gọi lỗ cho cú băng, cú kết hợp hoặc khi đánh bi 8. Dùng Đánh an toàn để chủ động nhường lượt.</p>
  <p><strong>Bida 9 bi.</strong> Chạm bi thấp số nhất trước. Đưa bi 9 vào lỗ hợp lệ để thắng. Sau cú phá hợp lệ có thể chọn push-out.</p>
  <p><strong>Libre và 3 băng.</strong> Chạm hai bi mục tiêu để ghi điểm. Với 3 băng, bi chủ phải chạm băng ít nhất ba lần trước bi mục tiêu thứ hai. Libre thắng ở 10 điểm, 3 băng thắng ở 5 điểm.</p>
  <p><strong>Đặt bi cái.</strong> Khi đề ba, kéo bi vào vùng sáng sau vạch. Sau lỗi bida lỗ, kéo bi đến vị trí luật cho phép. Viền xanh báo vị trí hợp lệ. Chọn Xác nhận vị trí để chuyển về góc ngắm.</p>`);

function applySettings() {
  scene?.settings(prefs.quality);
  sound.volume = prefs.volume; sound.update();
  $('lobby-name').textContent = prefs.name;
  renderAvatar('lobby-avatar', prefs.name, avatar);
  save(); sync();
}
btn('lobby-online').onclick = onlineMenu;
btn('lobby-practice').onclick = () => startMenu(mode, true);
btn('lobby-resume').onclick = () => { showLobby(false); sync(); };
btn('lobby-settings').onclick = showSettings;
btn('lobby-history').onclick = historyMenu;
btn('lobby-help').onclick = helpMenu;
for (const entry of Object.keys(MODES) as Mode[]) btn('lobby-' + entry).onclick = () => startMenu(entry);
btn('lobby-shop').onclick = () => {
  const categories = Object.keys(catalog) as (keyof Appearance)[];
  show('Tiệm bida', `<form id="shop-form"><div class="shop-catalog">${categories.map(key => {
    const { name, choices } = catalog[key];
    return `<fieldset class="shop-category"><legend>${name}</legend><div class="shop-choices">${choices.map((choice, i) =>
      `<label><input type="radio" name="${key}" value="${i}" ${appearance[key] === i ? 'checked' : ''}>
      <span><i style="--sample:${choice.color}"></i>${choice.name}</span></label>`).join('')}</div></fieldset>`;
  }).join('')}</div><div class="dialog-actions"><button type="button" class="button" id="shop-show">Xem trên bàn 3D</button>
  <button type="submit" class="button primary">Trang bị</button></div></form>`);
  const form = $<HTMLFormElement>('shop-form');
  const equip = () => {
    const values = new FormData(form);
    const picks: Partial<Appearance> = {};
    for (const key of categories) picks[key] = Number(values.get(key));
    appearance = appearanceFrom(picks);
    write('md-appearance-v1', appearance);
    scene?.appearance(appearance);
    dialog.close();
  };
  form.onsubmit = event => { event.preventDefault(); equip(); };
  btn('shop-show').onclick = () => {
    equip();
    if (hasMatch) { showLobby(false); sync(); }
    else newMatch(mode, level, true);
  };
};
function showSettings() {
  show('Cài đặt', `<div class="form-grid">
    <label>Tên người chơi<input id="name-input" maxlength="23" autocomplete="nickname"></label>
    <label>Ảnh đại diện<input id="avatar-input" type="file" accept="image/png,image/jpeg,image/webp"></label>
    <label>Đồ họa<select id="graphics"><option value="low">Thấp</option><option value="medium">Trung bình</option><option value="high">Cao</option></select></label>
    <label>Âm lượng hiệu ứng<input id="volume" type="range" min="0" max="1" step=".01"></label>
    <label class="check"><input id="guide-pref" type="checkbox">Hiện đường ngắm</label>
    <label class="check"><input id="warm-pref" type="checkbox">Nhấp cơ khi ngắm</label>
    <label>Tốc độ nhấp cơ<input id="warm-speed" type="range" min=".5" max="2" step=".1"></label>
    ${mobileMedia.matches ? '<label>Độ nhạy vuốt ngắm <output id="touch-value"></output><input id="touch-sensitivity" type="range" min=".35" max="2.5" step=".05"></label>' : ''}
    <label>Độ cao camera<input id="height" type="range" min=".23" max="1.2" step=".01"></label>
    <label>Khoảng cách camera<input id="distance" type="range" min=".65" max="2.05" step=".01"></label></div>
    <p id="install-note" role="status" hidden></p>
    <div class="dialog-actions">${mobileMedia.matches ? '<button type="button" class="button" id="install-game">Thêm vào màn hình chính</button>' : ''}
    <button type="button" class="button primary" id="save-prefs">Lưu</button></div>`);
  const input = (id: string) => $<HTMLInputElement>(id);
  input('name-input').value = prefs.name;
  $<HTMLSelectElement>('graphics').value = prefs.quality;
  input('volume').valueAsNumber = prefs.volume; input('height').valueAsNumber = prefs.height; input('distance').valueAsNumber = prefs.distance;
  input('guide-pref').checked = prefs.guide;
  input('warm-pref').checked = prefs.warmup; input('warm-speed').valueAsNumber = prefs.warmSpeed;
  if (mobileMedia.matches) {
    const sensitivity = input('touch-sensitivity');
    sensitivity.valueAsNumber = prefs.touchSensitivity;
    const showValue = () => { $('touch-value').textContent = sensitivity.value + '×'; };
    sensitivity.oninput = showValue; showValue();
    btn('install-game').onclick = () => {
      if (installPrompt) { void installPrompt.prompt(); installPrompt = undefined; return; }
      const note = $('install-note'); note.hidden = false;
      note.textContent = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
        ? 'Trong Safari, chọn Chia sẻ → Thêm vào MH chính → Mở dưới dạng ứng dụng web.'
        : 'Mở menu trình duyệt rồi chọn Cài đặt ứng dụng hoặc Thêm vào màn hình chính.';
    };
  }
  btn('save-prefs').onclick = async () => {
    const file = input('avatar-input').files?.[0];
    if (file) {
      if (file.size > 512_000 || !/^image\/(?:png|jpeg|webp)$/.test(file.type)) {
        const note = $('install-note'); note.hidden = false;
        note.textContent = 'Chọn ảnh PNG, JPG hoặc WebP tối đa 500 KB.';
        return;
      }
      avatar = await new Promise<string>(resolve => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => resolve('');
        reader.readAsDataURL(file);
      });
      write('md-avatar-v1', avatar);
    }
    prefs = { ...prefs, name: input('name-input').value.trim() || 'Bạn', quality: $<HTMLSelectElement>('graphics').value as Quality,
      volume: input('volume').valueAsNumber, height: input('height').valueAsNumber, distance: input('distance').valueAsNumber,
      guide: input('guide-pref').checked, warmup: input('warm-pref').checked, warmSpeed: input('warm-speed').valueAsNumber,
      touchSensitivity: input('touch-sensitivity')?.valueAsNumber ?? prefs.touchSensitivity };
    applySettings(); dialog.close();
  };
}

btn('camera').onclick = () => {
  const next = view === 'top' ? 'aim' : view === 'aim' ? 'follow' : 'top';
  if (next !== 'follow') preferredView = next;
  setView(next);
};

function updateSpin(marker = $('spin-mark')) {
  marker.style.left = 50 + aim.side * 35 + '%';
  marker.style.top = 50 - aim.vertical * 35 + '%';
}
btn('spin').onclick = () => {
  if (!ready()) return;
  show('Ép phê và góc nâng cơ', `<div class="spin-pad" id="spin-pad" aria-hidden="true"><span id="spin-point"></span></div>
    <div class="form-grid">
    <label>Ép phê trái / phải <input id="side" type="range" min="-.9" max=".9" step=".01"></label>
    <label>Trô / cu-lê <input id="vertical" type="range" min="-.9" max=".9" step=".01"></label>
    <label>Góc nâng cơ <output id="degrees"></output><input id="elevation" type="range" min="0" max="36" step="1"></label></div>
    <div class="dialog-actions"><button type="button" class="button" id="spin-reset">Đưa về giữa</button><button type="button" class="button primary" id="spin-done">Xong</button></div>`);
  const node = $('spin-pad'), marker = $('spin-point');
  const side = $<HTMLInputElement>('side'), vertical = $<HTMLInputElement>('vertical'), el = $<HTMLInputElement>('elevation');
  el.valueAsNumber = Math.round(aim.elevation * 180 / Math.PI);
  const syncSpin = () => {
    side.valueAsNumber = aim.side; vertical.valueAsNumber = aim.vertical;
    updateSpin(marker); updateSpin(); $('degrees').textContent = el.value + '°';
  };
  const setSpin = (x: number, y: number) => {
    const length = Math.max(1, Math.hypot(x, y) / .9);
    aim.side = x / length; aim.vertical = y / length;
    aim.elevation = el.valueAsNumber * Math.PI / 180;
    syncSpin();
  };
  const move = (event: PointerEvent) => {
    const r = node.getBoundingClientRect();
    setSpin((event.clientX - r.left - r.width / 2) / (r.width * .35),
      (r.top + r.height / 2 - event.clientY) / (r.height * .35));
  };
  node.onpointerdown = e => { node.setPointerCapture(e.pointerId); move(e); };
  node.onpointermove = e => { if (node.hasPointerCapture(e.pointerId)) move(e); };
  for (const slider of [side, vertical, el]) slider.oninput = () => setSpin(side.valueAsNumber, vertical.valueAsNumber);
  btn('spin-reset').onclick = () => { el.valueAsNumber = 2; setSpin(0, 0); };
  btn('spin-done').onclick = () => dialog.close();
  syncSpin();
};
btn('call').onclick = () => {
  const legal = targets(game.state, game.balls);
  const declaration = called && called !== 'safety' ? called : null;
  show('Gọi lỗ', `<div class="form-grid"><label>Bi mục tiêu<select id="call-ball">${legal.map(id =>
    `<option value="${id}" ${id === declaration?.ball ? 'selected' : ''}>Bi ${id}</option>`).join('')}</select></label>
    <div class="pocket-grid">${names.map((name, i) =>
    `<button type="button" class="button glass" id="pocket-${i}" aria-pressed="${i === declaration?.pocket}">${name}</button>`).join('')}</div></div>
    <div class="dialog-actions"><button type="button" class="button" id="safety">Đánh an toàn</button>
    <button type="button" class="button" id="clear-call">Hủy gọi lỗ</button></div>`);
  for (let i = 0; i < names.length; i++) btn('pocket-' + i).onclick = () => {
    called = { ball: Number($<HTMLSelectElement>('call-ball').value), pocket: i }; setView('top'); dialog.close(); sync();
  };
  btn('safety').onclick = () => { called = 'safety'; dialog.close(); sync(); };
  btn('clear-call').onclick = () => { called = null; dialog.close(); sync(); };
};
btn('push').onclick = () => { push = !push; sync(); tell(push ? 'Cú đánh tiếp theo là push-out' : 'Đã hủy push-out'); };
btn('push-return').onclick = returnPush;
btn('place-confirm').onclick = () => {
  if (!placing() || paused() || placementDrag || cue().state !== 'table' ||
    !canPlace(game.balls, game.table, cueId(game.state), cue().x, cue().z, kitchenOnly())) return;
  if (onlineMatch) { sendOnline('place', { x: cue().x, z: cue().z }); return; }
  practicePlacement = false; game.state.placement = null; tell('');
  startTurnView(); sync();
};
function practiceMenu() {
  if (practicePlacement) { newMatch(mode, level, true); return; }
  show('Luyện tập tự do', '<div class="dialog-actions"><button type="button" class="button" id="reposition">Đặt lại bi chủ</button><button type="button" class="button primary" id="reset-rack">Xếp lại bi</button></div>');
  btn('reposition').onclick = () => { dialog.close(); practicePlacement = true; startTurnView(); sync(); };
  btn('reset-rack').onclick = () => { dialog.close(); newMatch(mode, level, true); };
}

slider.addEventListener('pointerdown', e => {
  if (!ready() || e.button !== 0 || power.dragging) return;
  e.preventDefault();
  pointerKey = false;
  sound.start();
  dragging.clear();
  slider.focus({ preventScroll: true });
  if (power.start(e.pointerId, e.clientY, slider.clientHeight * .91)) slider.setPointerCapture(e.pointerId);
});
slider.addEventListener('pointermove', e => power.move(e.pointerId, e.clientY));
slider.addEventListener('pointerup', e => power.end(e.pointerId, e.clientY));
slider.addEventListener('pointercancel', e => power.cancel(e.pointerId));
slider.addEventListener('lostpointercapture', e => power.cancel(e.pointerId));
slider.addEventListener('blur', () => power.cancel());
let pointerKey = false;
slider.addEventListener('keydown', e => {
  if (!ready() || power.dragging || !['ArrowDown', 'ArrowUp', 'Escape'].includes(e.key)) return;
  e.preventDefault();
  sound.start();
  if (e.key === 'Escape') { power.cancel(); pointerKey = false; return; }
  if (e.key === 'ArrowDown') pointerKey = true;
  power.nudge(e.key === 'ArrowDown' ? .05 : -.05);
});
slider.addEventListener('keyup', e => {
  if (e.key !== 'ArrowDown' || !pointerKey) return;
  pointerKey = false;
  if (ready()) power.release(); else power.cancel();
});

const dragging = new Map<number, { x: number; y: number; multi: boolean }>();
function draftAt(event: PointerEvent): PlacementPreview | null {
  const point = scene?.pick(event.clientX, event.clientY, game.table.r);
  if (!point) return null;
  const { x, z } = point;
  const kitchen = kitchenOnly();
  return { x, z, kitchen, valid: canPlace(game.balls, game.table, cueId(game.state), x, z, kitchen) };
}

function canvasInput(canvas: HTMLCanvasElement) {
  canvas.addEventListener('webglcontextlost', e => {
    e.preventDefault(); renderLost = true; power.cancel(); placementDrag = null;
    tell('Đã mất kết nối WebGL'); sync();
  });
  canvas.addEventListener('webglcontextrestored', () => {
    scene?.restoreGraphics(game.balls);
    renderLost = false; tell('Đã khôi phục WebGL'); sync();
  });
  canvas.addEventListener('pointerdown', e => {
    if (e.button !== 0 || paused() || power.dragging || dragging.size >= 2) return;
    if (placing()) {
      if (placementDrag || isBusy() || game.state.breakChoice) return;
      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      placementDrag = { pointer: e.pointerId, preview: draftAt(e) };
      placementStatus();
      return;
    }
    sound.start();
    canvas.setPointerCapture(e.pointerId);
    dragging.set(e.pointerId, { x: e.clientX, y: e.clientY, multi: false });
    if (dragging.size > 1) dragging.forEach(p => p.multi = true);
  });
  canvas.addEventListener('pointermove', e => {
    if (placing()) {
      if (placementDrag?.pointer === e.pointerId && !paused()) {
        placementDrag.preview = draftAt(e);
        placementStatus();
      }
      return;
    }
    const p = dragging.get(e.pointerId);
    if (!p || paused() || power.dragging) return;
    if (dragging.size === 2) {
      const q = [...dragging.values()].find(q => q !== p)!;
      zoom((Math.hypot(p.x - q.x, p.y - q.y) - Math.hypot(e.clientX - q.x, e.clientY - q.y)) * .0042, false);
    } else if (!p.multi && !isBusy() && isHuman() && game.state.winner === null) {
      const dx = e.clientX - p.x;
      const multiplier = e.pointerType === 'touch' && gaming()
        ? prefs.touchSensitivity * (.00135 + Math.min(.0041, Math.abs(dx) * .00023))
        : e.pointerType === 'touch' ? .0044 : .0058;
      aim.angle = (aim.angle - dx * multiplier) % (2 * Math.PI);
    }
    p.x = e.clientX; p.y = e.clientY;
  });
  canvas.addEventListener('pointerup', e => {
    if (placementDrag?.pointer === e.pointerId) {
      const at = placing() && !paused() ? draftAt(e) : null;
      placementDrag = null;
      if (at?.valid) place(game.balls, game.table, cueId(game.state), at.x, at.z, at.kitchen);
      placementStatus();
      return;
    }
    if (dragging.delete(e.pointerId)) save();
  });
  const cancel = (e: PointerEvent) => {
    dragging.delete(e.pointerId);
    if (placementDrag?.pointer !== e.pointerId) return;
    placementDrag = null;
    placementStatus();
  };
  canvas.addEventListener('pointercancel', cancel);
  canvas.addEventListener('lostpointercapture', cancel);
  canvas.addEventListener('wheel', e => {
    if (paused()) return;
    if (placing()) { e.preventDefault(); return; }
    e.preventDefault(); zoom(e.deltaY * .0014, true);
  }, { passive: false });
  canvas.addEventListener('keydown', e => {
    if (paused() || placing() || isBusy() || !isHuman() || game.state.winner !== null) return;
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault(); aim.angle += e.key === 'ArrowLeft' ? .012 : -.012;
  });
}
function zoom(delta: number, persist: boolean) {
  prefs.distance = Math.max(.65, Math.min(2.05, prefs.distance + delta));
  if (persist) save();
}
window.addEventListener('blur', () => {
  power.cancel(); dragging.clear(); placementDrag = null; pointerKey = false; placementStatus();
});
matchMedia('(orientation: portrait)').addEventListener('change', () => {
  if (!gaming()) return;
  power.cancel(); dragging.clear(); placementDrag = null; pointerKey = false;
  scene?.snapView(); placementStatus();
});
document.addEventListener('visibilitychange', () => {
  suspended = document.hidden; power.cancel(); dragging.clear(); placementDrag = null; sync();
});
document.addEventListener('pointerdown', () => sound.start(), { once: true });
function ensureScene() {
  if (scene) return;
  try {
    scene = new Scene(viewport, mobileMedia.matches, $('table-frame'));
    $('error-screen')?.remove();
    gamingLayout();
    scene.settings(prefs.quality);
    scene.appearance(appearance);
    canvasInput(scene.renderer.domElement);
  } catch (error) {
    console.error(error);
    if ($('error-screen')) return;
    const message = document.createElement('div');
    message.id = 'error-screen';
    message.textContent = 'Không thể khởi tạo WebGL. Hãy kiểm tra tăng tốc đồ họa rồi tải lại trang.';
    viewport.append(message);
  }
}
applySettings();
requestAnimationFrame(frame);
const invitation = new URL(location.href).searchParams.get('room');
if (import.meta.env.PROD && 'serviceWorker' in navigator)
  void navigator.serviceWorker.register(new URL('./sw.js', location.href), { updateViaCache: 'none' }).catch(() => {});
if (online.session && (!invitation || invitation === online.session.code)) {
  try { online.start(online.session); } catch (error) { tell((error as Error).message); }
} else if (invitation && /^\d{6}$/.test(invitation)) onlineMenu();
