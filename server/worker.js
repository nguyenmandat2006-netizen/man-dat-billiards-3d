import { breakDecision, modes, placeCue, play, shotInput } from './match.ts';
import { newTable, opponent } from '../src/rules.ts';
import { carom } from '../src/physics.ts';

const grace = 60_000;
const lifetime = 2 * 60 * 60_000;
const json = (data, status = 200) => Response.json(data, { status });
const nameOf = input => typeof input === 'string' ? input.trim().slice(0, 23) : '';
const credentials = () => crypto.randomUUID() + crypto.randomUUID();
const secretHash = async (secret) => Array.from(new Uint8Array(
  await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret))),
  byte => byte.toString(16).padStart(2, '0')).join('');

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/health') return json({ ok: true, protocol: 1 });
    const origin = request.headers.get('Origin');
    if (!origin || !String(env.ALLOWED_ORIGINS ?? 'http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:4173').split(',')
      .map(value => value.trim()).includes(origin)) return json({ error: 'Nguồn kết nối chưa được cho phép' }, 403);
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return json({ error: 'Cần kết nối WebSocket' }, 426);
    const code = url.pathname.match(/^\/rooms\/(\d{6})$/)?.[1];
    if (code) return env.ROOMS.getByName(code).fetch(request);
    if (url.pathname === '/create') {
      for (let attempt = 0; attempt < 8; attempt++) {
        const id = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, '0');
        const room = env.ROOMS.getByName(id);
        const response = await room.fetch(new Request(new URL('/allocate/' + id, url), request));
        if (response.status !== 409) return response;
      }
      return json({ error: 'Thử tạo phòng lại' }, 503);
    }
    return json({ error: 'Phòng không tồn tại' }, 404);
  },
};

export class Room {
  constructor(ctx) {
    this.ctx = ctx;
    this.room = null;
    this.replay = null;
    this.limits = new WeakMap();
    ctx.blockConcurrencyWhile(async () => { this.room = await ctx.storage.get('room') ?? null; });
  }

  async persist() {
    await this.ctx.storage.put('room', this.room);
    const now = Date.now();
    const deadlines = [this.room.expires, ...this.room.players.map(p => p?.deadline)]
      .filter(value => value && value > now);
    await this.ctx.storage.setAlarm(Math.min(...deadlines, now + lifetime));
  }

  send(socket, data) { if (socket.readyState === 1) socket.send(JSON.stringify(data)); }
  broadcast(data, except) {
    for (const socket of this.ctx.getWebSockets()) {
      if (socket !== except && socket.deserializeAttachment()?.seat !== undefined) this.send(socket, data);
    }
  }

  snapshot() {
    const { code, mode, goal, match, players, wins, busyUntil, winner, stats, message } = this.room;
    return { type: 'state', code, mode, goal, match, wins, busyUntil, winner, stats, message,
      players: players.map(player => player && ({ name: player.name, ready: player.ready, online: !player.deadline, deadline: player.deadline })) };
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    const allocate = path.startsWith('/allocate/');
    if (allocate && this.room) return new Response(null, { status: 409 });
    if (allocate) {
      this.room = { code: path.split('/').at(-1), players: [null, null], mode: 'eight', goal: 1, match: null,
        expires: Date.now() + 60_000, wins: [0, 0], busyUntil: 0, winner: null, message: '', stats: [{ shots: 0, fouls: 0, potted: 0 }, { shots: 0, fouls: 0, potted: 0 }] };
      await this.persist();
    }
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ allocate });
    this.send(server, { type: 'hello', code: this.room?.code });
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(socket, raw) {
    try {
      if (typeof raw !== 'string' || raw.length > 2048) throw Error('Gói tin không hợp lệ');
      const request = JSON.parse(raw);
      const now = Date.now();
      const rate = this.limits.get(socket);
      const count = rate && now - rate.since < 1000 ? rate : { since: now, count: 0 };
      this.limits.set(socket, count);
      if (++count.count > 22) return;
      if (request.type === 'ping') { this.send(socket, { type: 'pong', stamp: request.stamp, now }); return; }
      const binding = socket.deserializeAttachment();
      const room = this.room;
      if (!room || room.expires <= now) throw Error('Phòng không tồn tại hoặc đã đóng');
      if (binding.seat === undefined) {
        if (request.type !== 'join') throw Error('Cần tham gia phòng trước');
        const name = nameOf(request.name);
        if (typeof request.secret === 'string' && request.secret.length > 100) throw Error('Phiên không hợp lệ');
        const hash = request.secret ? await secretHash(request.secret) : null;
        let seat = hash ? room.players.findIndex(player => player?.hash === hash) : -1;
        let secret;
        if (seat < 0) {
          if (hash) throw Error('Phiên phòng đã hết hạn');
          if (!name) throw Error('Hãy nhập tên');
          seat = binding.allocate && !room.players[0] ? 0 : room.players[0] && !room.players[1] && !room.match ? 1 : -1;
          if (seat < 0) throw Error('Phòng đã đầy hoặc đã đóng');
          secret = credentials();
          // Reserve the seat before yielding to the digest.
          const player = room.players[seat] = { name, hash: null, ready: false, deadline: 0 };
          player.hash = await secretHash(secret);
          if (seat === 0) this.configure(request);
        } else {
          const player = room.players[seat];
          if (player.deadline && player.deadline <= now) throw Error('Đã hết thời gian kết nối lại');
          player.deadline = 0;
        }
        for (const other of this.ctx.getWebSockets()) if (other !== socket && other.deserializeAttachment()?.seat === seat) {
          other.serializeAttachment({});
          other.close(4001, 'Phiên đã chuyển');
        }
        socket.serializeAttachment({ seat });
        room.expires = now + lifetime;
        await this.persist();
        this.send(socket, { type: 'session', seat, code: room.code, secret });
        if (this.replay && now < room.busyUntil) this.send(socket, this.replay);
        this.broadcast(this.snapshot());
        return;
      }
      const seat = binding.seat;
      const other = room.players[opponent(seat)];
      if (!room.players[seat]) throw Error('Phiên đã đóng');
      if (request.type === 'aim') {
        if (room.match?.state.turn === seat && room.busyUntil <= now && room.winner === null && other && !other.deadline)
          this.broadcast({ type: 'aim', shot: shotInput(request.shot, true), warm: Boolean(request.warm), speed: Math.min(2, Math.max(.5, Number(request.speed) || 1)) }, socket);
        return;
      }
      if (request.type === 'emoji') {
        if (['👍', '👏', '🎱', '😄'].includes(request.value)) this.broadcast({ type: 'emoji', seat, value: request.value });
        return;
      }
      if (request.type === 'leave') {
        if (room.match) { room.winner ??= opponent(seat); room.message = 'Đối thủ đã rời phòng'; }
        room.players[seat] = null;
        socket.serializeAttachment({});
      } else if (request.type === 'claim') {
        if (!room.match || !other?.deadline || other.deadline > now) throw Error('Chưa hết thời gian chờ');
        room.winner ??= seat;
        room.message = 'Đối thủ hết thời gian kết nối lại';
      } else if (request.type === 'ready' && !room.match) {
        room.players[seat].ready = Boolean(request.value);
      } else if (request.type === 'configure' && seat === 0 && !room.match) {
        this.configure(request);
        room.players.forEach(player => { if (player) player.ready = false; });
      } else if (request.type === 'rematch' && room.winner !== null) {
        room.players[seat].ready = true;
        if (other?.ready && !other.deadline) {
          room.match = null;
          room.winner = null;
          room.wins = [0, 0]; room.busyUntil = 0;
          room.stats = [{ shots: 0, fouls: 0, potted: 0 }, { shots: 0, fouls: 0, potted: 0 }];
          room.players.forEach(player => { player.ready = false; });
        }
      } else if (request.type === 'start' && seat === 0 && !room.match && room.players.every(player => player?.ready && !player.deadline)) {
        room.match = newTable(room.mode); room.message = '';
        room.players.forEach(player => { player.ready = false; });
      } else {
        if (!room.match || room.winner !== null || !other || other.deadline || room.busyUntil > now)
          throw Error('Trận đang tạm dừng hoặc bi chưa dừng');
        if (room.match.state.winner !== null && request.type === 'rack' && seat === 0) {
          const turn = opponent(room.match.state.winner);
          room.match = newTable(room.mode); room.match.state.turn = turn;
        } else {
          if (room.match.state.turn !== seat || room.match.state.winner !== null) throw Error('Chưa đến lượt');
          if (request.type === 'place') placeCue(room.match, seat, request.x, request.z);
          else if (request.type === 'break') breakDecision(room.match, request.choice);
          else if (request.type === 'return' && room.match.state.pushReturn) {
            room.match.state.turn = opponent(seat); room.match.state.pushReturn = false;
          } else if (request.type === 'shot') {
            const candidate = structuredClone(room.match);
            const result = play(candidate, seat, request.shot, request.called, Boolean(request.push), room.goal, now);
            room.match = candidate;
            const { replay, cueHit, outcome, potted } = result;
            room.stats[seat].shots++;
            room.stats[seat].potted += potted;
            if (outcome.foul) room.stats[seat].fouls++;
            room.message = outcome.foul ? 'Phạm lỗi · ' + outcome.foul : outcome.message;
            room.busyUntil = replay.started + replay.frames.length * replay.interval;
            const won = room.match.state.winner;
            if (won !== null && (carom(room.mode) || ++room.wins[won] >= room.goal)) room.winner = won;
            this.replay = { type: 'replay', replay, cueHit };
            const packet = this.replay;
            setTimeout(() => { if (this.replay === packet) this.replay = null; }, room.busyUntil - now);
            this.broadcast(packet);
          } else throw Error('Thao tác không hợp lệ');
        }
      }
      room.expires = now + lifetime;
      await this.persist();
      this.broadcast(this.snapshot());
    } catch (error) {
      this.send(socket, { type: 'error', message: error instanceof Error ? error.message : 'Không thể thực hiện thao tác' });
    }
  }

  configure(request) {
    const mode = modes.includes(request.mode) ? request.mode : 'eight';
    const goal = Number(request.goal);
    this.room.mode = mode;
    this.room.goal = Number.isInteger(goal) && goal >= 1 && goal <= (carom(mode) ? 100 : 9) ? goal : 1;
  }

  async webSocketClose(socket) {
    const seat = socket.deserializeAttachment()?.seat;
    if (seat === undefined || !this.room?.players[seat] || this.ctx.getWebSockets().some(other =>
      other !== socket && other.readyState === 1 && other.deserializeAttachment()?.seat === seat)) return;
    this.room.players[seat].deadline = Date.now() + grace;
    await this.persist();
    this.broadcast(this.snapshot(), socket);
  }
  async webSocketError(socket) { await this.webSocketClose(socket); }
  async alarm() {
    if (!this.room) return;
    const now = Date.now();
    if (this.room.expires <= now) {
      for (const socket of this.ctx.getWebSockets()) socket.close(4000, 'Phòng đã đóng');
      this.room = null;
      await this.ctx.storage.deleteAll();
      return;
    }
    if (!this.room.match) this.room.players = this.room.players.map(player => player?.deadline && player.deadline <= now ? null : player);
    await this.persist();
    this.broadcast(this.snapshot());
  }
}
