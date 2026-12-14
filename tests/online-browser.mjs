import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const site = process.env.ONLINE_TEST_SITE ?? 'http://127.0.0.1:5173/';
const browser = process.env.CHROME_PATH ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const windows = [];
async function until(read, label, timeout = 20000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await read();
    if (value) return value;
    await delay(100);
  } while (Date.now() < deadline);
  throw Error('Timed out: ' + label);
}
async function open(mobile = false) {
  const profile = await mkdtemp(join(tmpdir(), 'md-online-edge-'));
  const process = spawn(browser, ['--headless=new', '--no-first-run', '--remote-debugging-port=0',
    '--user-data-dir=' + profile, '--use-angle=swiftshader', '--enable-unsafe-swiftshader', 'about:blank'],
  { stdio: 'ignore', windowsHide: true });
  const window = { profile, process, socket: null };
  windows.push(window);
  const port = await until(async () => {
    try { return Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); }
    catch { return 0; }
  }, 'Edge DevTools');
  const page = await until(async () => {
    const tabs = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    return tabs.find(tab => tab.type === 'page');
  }, 'browser page');
  const socket = window.socket = new WebSocket(page.webSocketDebuggerUrl);
  const errors = [];
  const traffic = { sent: [], received: [] };
  let id = 0;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const data = JSON.parse(event.data);
    if (data.method === 'Runtime.exceptionThrown') errors.push(data.params.exceptionDetails.exception?.description);
    if (['Network.webSocketFrameSent', 'Network.webSocketFrameReceived'].includes(data.method)) {
      try {
        const { type, message, replay } = JSON.parse(data.params.response.payloadData);
        traffic[data.method.endsWith('Sent') ? 'sent' : 'received'].push({ type, message, frames: replay?.frames.length });
      } catch { /* Development WebSocket or non-JSON frame. */ }
    }
    if (data.id) { const done = pending.get(data.id); pending.delete(data.id); done?.(data); }
  });
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve); socket.addEventListener('error', reject); });
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const command = ++id;
    const timer = setTimeout(() => { pending.delete(command); reject(Error('Browser command timed out: ' + method)); }, 30000);
    pending.set(command, data => { clearTimeout(timer); if (data.error) reject(Error(data.error.message)); else resolve(data.result); });
    socket.send(JSON.stringify({ id: command, method, params }));
  });
  await cdp('Runtime.enable');
  await cdp('Network.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: mobile ? 900 : 1050, height: mobile ? 450 : 720, deviceScaleFactor: 1, mobile });
  if (mobile) await cdp('Emulation.setTouchEmulationEnabled', { enabled: true });
  await cdp('Page.navigate', { url: site });
  const evaluate = async expression => (await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
  try { await until(() => evaluate('!!document.querySelector("#lobby-online")?.onclick'), 'game lobby rendered'); }
  catch (error) {
    throw Error(JSON.stringify({ message: error.message, errors,
      page: await evaluate('({url: location.href, text: document.body?.innerText.slice(0, 600)})') }));
  }
  return {
    cdp, errors, traffic, evaluate,
    click: id => evaluate(`document.getElementById(${JSON.stringify(id)}).click()`),
    value: (id, value) => evaluate(`document.getElementById(${JSON.stringify(id)}).value = ${JSON.stringify(value)}`),
    find: id => until(() => evaluate(`!!document.getElementById(${JSON.stringify(id)})`), id),
  };
}

try {
  const host = await open(), guest = await open(true);
  if (site.startsWith('https:')) {
    await until(() => host.evaluate(`(async () => {
      const names = await caches.keys();
      const prefix = 'man-dat:' + new URL('./', location.href).pathname + ':';
      return !!navigator.serviceWorker.controller && names.includes(prefix + 'shell-4') && !names.includes(prefix + 'shell-3') &&
        !names.includes(prefix + 'shell-1');
    })()`), 'current service worker shell');
  }
  await host.click('lobby-online');
  await host.value('online-name', 'Host browser');
  await host.evaluate('document.querySelector("#online-entry").requestSubmit()');
  await host.find('online-lobby');
  const code = await host.evaluate('document.querySelector("#dialog-title").textContent.match(/\\d{6}/)[0]');
  assert.match(code, /^\d{6}$/);
  await guest.click('lobby-online');
  await guest.value('online-name', 'Guest phone');
  await guest.value('online-code', code);
  await guest.click('online-join');
  await guest.find('online-lobby');
  await host.click('online-ready'); await guest.click('online-ready');
  await until(() => host.evaluate('!document.querySelector("#online-start").disabled'), 'both ready');
  await host.click('online-start');
  await until(() => host.evaluate('!document.querySelector("#dialog").open && !document.querySelector("#place-confirm").hidden'), 'host places cue ball');
  await until(() => guest.evaluate(`(() => {
    const canvas = document.querySelector('canvas')?.getBoundingClientRect();
    return document.querySelector('#lobby').hidden && canvas?.width === innerWidth && canvas?.height === innerHeight;
  })()`), 'guest entered the full-screen match');
  assert.equal(await guest.evaluate('document.querySelector("#power").getAttribute("aria-disabled")'), 'true');
  await host.click('place-confirm');
  await until(() => host.evaluate('document.querySelector("#power").getAttribute("aria-disabled") === "false"'), 'placement accepted');
  assert.equal(await host.evaluate('document.querySelector("#camera-label").textContent'), 'Góc ngắm');
  await host.evaluate('document.querySelector("#power").focus({ preventScroll: true })');
  const arrow = { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 };
  for (let i = 0; i < 10; i++) await host.cdp('Input.dispatchKeyEvent', { ...arrow, type: 'keyDown', autoRepeat: i > 0 });
  await until(() => host.evaluate('Number(document.querySelector("#power").getAttribute("aria-valuenow")) >= 45'), 'shot power charged');
  await Promise.all([host, guest].map(player => player.evaluate(`(() => {
    const label = document.querySelector('#camera-label');
    window.replayViews = [];
    new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) window.replayViews.push(node.textContent);
    }).observe(label, { childList: true });
  })()`)));
  await host.cdp('Input.dispatchKeyEvent', { ...arrow, type: 'keyUp' });
  const replaySize = player => player.traffic.received.find(packet => packet.type === 'replay')?.frames;
  try {
    const [hostFrames, guestFrames] = await Promise.all([host, guest].map(player => until(() => replaySize(player), 'official replay')));
    assert.equal(hostFrames, guestFrames);
    assert.ok(hostFrames > 1);
    await Promise.all([host, guest].map(player => until(
      () => player.evaluate('window.replayViews.includes("Theo bi")'), 'cinematic replay view')));
  } catch (error) {
    throw Error(error.message + ' ' + JSON.stringify([host.traffic, guest.traffic]));
  }
  await guest.cdp('Page.reload');
  await until(() => guest.evaluate('document.querySelector("#arena").dataset.online === "true" && !document.querySelector("#arena").hidden'), 'guest restored on reload');
  assert.deepEqual(host.errors, []);
  assert.deepEqual(guest.errors, []);
  console.log('Two isolated Edge browser processes passed: desktop room creation, landscape phone join, start, cue placement, shot replay and reload.');
} finally {
  await Promise.all(windows.map(async ({ profile, process, socket }) => {
    socket?.close();
    process.kill();
    await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }).catch(() => {});
  }));
}
