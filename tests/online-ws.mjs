import assert from 'node:assert/strict';
import WebSocket from 'ws';

const server = process.env.ONLINE_TEST_URL ?? 'ws://127.0.0.1:8787';
const origin = process.env.ONLINE_TEST_ORIGIN ?? 'http://127.0.0.1:5173';
const clients = [];

async function client(path) {
  const socket = new WebSocket(server + path, { origin });
  clients.push(socket);
  let inbox = [];
  socket.on('message', raw => inbox.push(JSON.parse(raw.toString())));
  const receive = async (type, predicate = () => true, ms = 12000) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const index = inbox.findIndex(packet => packet.type === type && predicate(packet));
      if (index >= 0) return inbox.splice(index, 1)[0];
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw Error(type + ' not received: ' + JSON.stringify(inbox.map(p => p.message || p.type)));
  };
  await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
  await receive('hello');
  return { send: (type, payload = {}) => socket.send(JSON.stringify({ type, ...payload })), receive, close: () => socket.close() };
}

try {
  const host = await client('/create');
  host.send('join', { name: 'Host', mode: 'eight', goal: 3 });
  const session = await host.receive('session');
  assert.match(session.code, /^\d{6}$/);
  assert.equal(session.seat, 0);
  assert.ok(session.secret.length >= 64);
  const path = '/rooms/' + session.code;
  const guest = await client(path);
  guest.send('join', { name: 'Guest' });
  const guestSession = await guest.receive('session');
  assert.equal(guestSession.seat, 1);
  const stranger = await client(path);
  stranger.send('join', { name: 'Other' });
  await stranger.receive('error', e => /đầy/.test(e.message));
  host.send('ready', { value: true });
  guest.send('ready', { value: true });
  await host.receive('state', s => s.players.every(p => p?.ready));
  host.send('start');
  await guest.receive('state', s => s.match?.state.placement === 'kitchen');
  const shot = { angle: 0, power: .67, side: 0, vertical: 0, elevation: .035 };
  guest.send('shot', { shot });
  await guest.receive('error', e => /lượt/.test(e.message));
  host.send('place', { x: .5, z: 0 });
  await host.receive('error', e => /Vị trí/.test(e.message));
  host.send('place', { x: -.9, z: .1 });
  await host.receive('state', s => s.match && !s.match.state.placement);
  host.send('shot', { shot });
  host.send('shot', { shot });
  const packet = await host.receive('replay');
  assert.deepEqual(packet, await guest.receive('replay'));
  const result = await host.receive('state', s => s.stats[0].shots === 1);
  assert.deepEqual(result, await guest.receive('state', s => s.stats[0].shots === 1));
  await host.receive('error', e => /bi chưa dừng|Chưa đến lượt/.test(e.message));
  assert.equal(result.busyUntil, packet.replay.started + packet.replay.frames.length * packet.replay.interval);
  guest.close();
  await host.receive('state', s => s.players[1]?.online === false);
  const resumed = await client(path);
  resumed.send('join', { secret: guestSession.secret });
  assert.equal((await resumed.receive('session')).seat, 1);
  assert.deepEqual((await resumed.receive('state', s => s.stats[0].shots === 1)).match, result.match);
  console.log('WebSocket room protocol passed: two clients, authoritative replay, turn and placement validation, busy lock, disconnect, resume.');
} finally {
  for (const socket of clients) socket.terminate();
}
