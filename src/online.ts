import type { Match, Replay } from '../server/match.ts';
import type { Mode, Shot } from './physics.ts';
import type { Player } from './rules.ts';

export type RoomState = {
  type: 'state'; code: string; mode: Mode; goal: number; match: Match | null;
  wins: [number, number]; winner: Player | null; busyUntil: number; message: string;
  players: ({ name: string; ready: boolean; online: boolean; deadline: number } | null)[];
  stats: { shots: number; fouls: number; potted: number }[];
};
type Session = { code: string; seat: Player; secret: string };
export type OnlinePacket = RoomState | { type: 'hello' } | ({ type: 'session' } & Session) |
  { type: 'pong'; stamp: number; now: number } | { type: 'replay'; replay: Replay; cueHit: { strength: number; miscue: boolean } } |
  { type: 'aim'; shot: Shot; warm: boolean; speed: number } | { type: 'error'; message: string } |
  { type: 'emoji'; seat: Player; value: string };
const key = 'md-online-session-v1';

export function savedSession(): Session | null {
  try { return JSON.parse(sessionStorage.getItem(key) ?? 'null'); } catch { return null; }
}

export class Online {
  socket?: WebSocket;
  session = savedSession();
  state?: RoomState;
  latency = 0;
  clockOffset = 0;
  private timer = 0;
  private ping = 0;
  private attempts = 0;
  private authenticated = false;
  private entry?: { name?: string; code?: string; mode?: Mode; goal?: number; secret?: string };

  constructor(private onPacket: (packet?: OnlinePacket) => void) {}

  get connected() { return this.socket?.readyState === WebSocket.OPEN && this.authenticated; }
  get now() { return Date.now() + this.clockOffset; }

  start(entry: NonNullable<Online['entry']>) {
    const value = import.meta.env.VITE_ONLINE_URL;
    if (!value) throw Error('Máy chủ online chưa được cấu hình');
    const url = new URL(value);
    const local = ['localhost', '127.0.0.1'].includes(url.hostname);
    if (!(url.protocol === 'wss:' || url.protocol === 'https:' || (local && location.protocol !== 'https:' &&
      ['http:', 'ws:'].includes(url.protocol)))) throw Error('Địa chỉ máy chủ công khai phải dùng HTTPS/WSS');
    url.protocol = local && ['http:', 'ws:'].includes(url.protocol) ? 'ws:' : 'wss:';
    clearTimeout(this.timer);
    const previous = this.socket;
    this.socket = undefined; previous?.close();
    this.authenticated = false;
    if (!entry.secret) {
      this.session = null; this.state = undefined;
      sessionStorage.removeItem(key);
    }
    this.entry = entry;
    url.pathname = entry.code ? '/rooms/' + entry.code : '/create';
    url.search = ''; url.hash = '';
    const socket = this.socket = new WebSocket(url);
    const ping = () => this.send('ping', { stamp: Date.now() });
    socket.onmessage = event => {
      if (this.socket !== socket) return;
      const packet = JSON.parse(event.data) as OnlinePacket;
      if (packet.type === 'hello') { this.send('join', entry); ping(); return; }
      if (packet.type === 'session') {
        const secret = packet.secret || entry.secret;
        if (!secret) return;
        this.session = { code: packet.code, seat: packet.seat, secret };
        this.authenticated = true;
        sessionStorage.setItem(key, JSON.stringify(this.session));
        this.attempts = 0;
        clearInterval(this.ping);
        this.ping = window.setInterval(ping, 5000);
      }
      if (packet.type === 'pong') {
        this.latency = Date.now() - packet.stamp;
        this.clockOffset = packet.now - (packet.stamp + this.latency / 2);
      }
      if (packet.type === 'state') this.state = packet;
      if (packet.type === 'error' && !this.connected) {
        this.entry = undefined;
        this.session = null;
        sessionStorage.removeItem(key);
        socket.close();
      }
      this.onPacket(packet);
    };
    socket.onclose = event => {
      if (this.socket !== socket) return;
      this.authenticated = false;
      clearInterval(this.ping);
      this.onPacket(event.code === 4001 ? { type: 'error', message: 'Phiên đã mở ở cửa sổ khác' } : undefined);
      if (event.code === 4001 || event.code === 4000) { this.entry = undefined; return; }
      if (this.entry && this.session) {
        const next = this.session;
        this.timer = window.setTimeout(() => this.start(next), Math.min(5000, 650 * 2 ** this.attempts++));
      }
    };
  }

  send(type: string, data: Record<string, unknown> = {}) {
    if (this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify({ type, ...data }));
    return true;
  }

  leave() {
    this.send('leave');
    this.entry = undefined;
    clearTimeout(this.timer);
    clearInterval(this.ping);
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
    this.state = undefined; this.session = null;
    sessionStorage.removeItem(key);
  }
}
