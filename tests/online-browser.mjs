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
  let id = 0;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const data = JSON.parse(event.data);
    if (data.method === 'Runtime.exceptionThrown') errors.push(data.params.exceptionDetails.exception?.description);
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
  await cdp('Emulation.setDeviceMetricsOverride', { width: mobile ? 900 : 1050, height: mobile ? 450 : 720, deviceScaleFactor: 1, mobile });
  if (mobile) await cdp('Emulation.setTouchEmulationEnabled', { enabled: true });
  await cdp('Page.navigate', { url: site });
  const evaluate = async expression => (await cdp('Runtime.evaluate', { expression, returnByValue: true })).result.value;
  try { await until(() => evaluate('!!document.querySelector("#lobby-online")?.onclick'), 'game lobby rendered'); }
  catch (error) {
    throw Error(JSON.stringify({ message: error.message, errors,
      page: await evaluate('({url: location.href, text: document.body?.innerText.slice(0, 600)})') }));
  }
  return {
    cdp, errors, evaluate,
    click: id => evaluate(`document.getElementById(${JSON.stringify(id)}).click()`),
    value: (id, value) => evaluate(`document.getElementById(${JSON.stringify(id)}).value = ${JSON.stringify(value)}`),
    find: id => until(() => evaluate(`!!document.getElementById(${JSON.stringify(id)})`), id),
  };
}

try {
  const host = await open(), guest = await open(true);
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
  assert.equal(await guest.evaluate('document.querySelector("#power").getAttribute("aria-disabled")'), 'true');
  await host.click('place-confirm');
  await until(() => host.evaluate('document.querySelector("#power").getAttribute("aria-disabled") === "false"'), 'placement accepted');
  const track = await host.evaluate('(() => {const r=document.querySelector("#power").getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height*.25,h:r.height}})()');
  await host.cdp('Input.dispatchMouseEvent', { type:'mousePressed', button:'left', buttons:1, clickCount:1, x:track.x, y:track.y });
  await host.cdp('Input.dispatchMouseEvent', { type:'mouseMoved', button:'none', buttons:1, x:track.x, y:track.y+track.h*.55 });
  await host.cdp('Input.dispatchMouseEvent', { type:'mouseReleased', button:'left', buttons:0, clickCount:1, x:track.x, y:track.y+track.h*.55 });
  for (const player of [host, guest]) await until(() => player.evaluate('document.querySelector("#turn-text").textContent === "Bi đang lăn"'), 'official replay');
  await guest.cdp('Page.reload');
  await until(() => guest.evaluate('document.querySelector("#match-kind").textContent.includes("ONLINE")'), 'guest restored on reload');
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
