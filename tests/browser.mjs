import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const profile = await mkdtemp(join(tmpdir(), 'md-billiards-edge-'));
const contentTypes = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.mp3': 'audio/mpeg',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.webp': 'image/webp' };
const server = createServer(async (req, res) => {
  try {
    const prefix = '/billiards/';
    const path = new URL(req.url, 'http://localhost').pathname;
    if (!path.startsWith(prefix)) throw new Error('Missing project prefix');
    const file = join(dist, path.slice(prefix.length) || 'index.html');
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': contentTypes[extname(file)] ?? 'application/octet-stream' }).end(data);
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port + '/billiards/';
const browser = process.env.CHROME_PATH ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const chrome = spawn(browser, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0',
  '--user-data-dir=' + profile, '--use-angle=swiftshader', '--enable-unsafe-swiftshader', 'about:blank'],
  { stdio: 'ignore', windowsHide: true });
let socket, galleryServer;

async function until(fn, label, timeout = 16000) {
  const end = Date.now() + timeout;
  do {
    const value = await fn();
    if (value) return value;
    await delay(100);
  } while (Date.now() < end);
  throw new Error('Timed out: ' + label);
}

try {
  const port = await until(async () => {
    try { return (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim(); }
    catch { return null; }
  }, 'DevTools port');
  const tabs = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  socket = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let messageId = 0;
  const errors = [];
  const callbacks = new Map();
  socket.addEventListener('message', e => {
    const msg = JSON.parse(e.data);
    if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails);
    const callback = callbacks.get(msg.id);
    if (!callback) return;
    callbacks.delete(msg.id);
    if (msg.error) callback.reject(new Error(msg.error.message));
    else callback.resolve(msg.result);
  });
  const cdp = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++messageId;
    const timer = setTimeout(() => {
      callbacks.delete(id);
      reject(new Error('Browser command timed out: ' + method));
    }, 45000);
    callbacks.set(id, {
      resolve(value) { clearTimeout(timer); resolve(value); },
      reject(error) { clearTimeout(timer); reject(error); },
    });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const ev = async expression => {
    const result = await cdp('Runtime.evaluate', { expression, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const status = () => ev('document.querySelector("#turn-text")?.textContent');
  const waitStatus = async (message, timeout) => {
    try { await until(async () => (await status()) === message, message, timeout); }
    catch (error) {
      throw new Error(error.message + ' (current status: ' + await status() + ', input: ' +
        JSON.stringify(await ev('window.inputAudit?.slice(-12)')) + ')');
    }
  };
  const setting = (width, height, mobile) => cdp('Emulation.setDeviceMetricsOverride', {
    width, height, deviceScaleFactor: 1, mobile, screenOrientation: {
      type: width > height ? 'landscapePrimary' : 'portraitPrimary', angle: width > height ? 90 : 0,
    },
  });
  const getSlider = () => ev(`(() => {
    const r = document.querySelector("#power").getBoundingClientRect();
    return { x: r.left + 16, y: r.top + 4, h: r.height - 8 };
  })()`);
  const percent = () => ev('Number(document.querySelector("#power").getAttribute("aria-valuenow"))');
  const mouse = (type, x, y) => cdp('Input.dispatchMouseEvent', {
    type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1,
  });
  const touch = (type, touchPoints) => cdp('Input.dispatchTouchEvent', { type, touchPoints });
  const click = id => ev('document.getElementById(' + JSON.stringify(id) + ').click()');
  const powerLocked = () => ev('document.querySelector("#power").getAttribute("aria-disabled") === "true"');
  const cameraLabel = () => ev('document.querySelector("#camera-label").textContent');
  const openSettings = async () => { await click('pause'); await click('pause-settings'); };
  const rendered = () => cdp('Runtime.evaluate', {
    expression: 'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))',
    awaitPromise: true, returnByValue: true,
  });
  const tablePoint = (x, z, isCarom = false) => ev(`(() => {
    const r = document.querySelector('canvas').getBoundingClientRect();
    const safe = document.querySelector('#table-frame').getBoundingClientRect();
    const fov = Math.tan(42 * Math.PI / 360);
    const portrait = r.width < r.height;
    const w = ${isCarom ? '1.595' : '1.467'}, h = ${isCarom ? '.885' : '.824'};
    const distance = JSON.parse(localStorage.getItem('md-options-v1'))?.distance ?? 1.44;
    const zoom = 1 + Math.max(0, distance - 1.44) * .23;
    const fit = zoom * Math.max((portrait ? h : w) * r.height / safe.width, (portrait ? w : h) * r.height / safe.height);
    const scale = r.height / (2 * (fit + (.06 - ${isCarom ? '.03075' : '.028575'}) * fov));
    return { x: safe.left + safe.width / 2 + (portrait ? (${z}) : (${x})) * scale,
      y: safe.top + safe.height / 2 + (portrait ? -(${x}) : (${z})) * scale, id: 2 };
  })()`);
  const dragPoint = (type, point, mobile) => mobile
    ? touch({ down: 'touchStart', move: 'touchMove', up: 'touchEnd' }[type], type === 'up' ? [] : [point])
    : mouse({ down: 'mousePressed', move: 'mouseMoved', up: 'mouseReleased' }[type], point.x, point.y);
  const checkDrag = async (start, point, mobile, expected) => {
    for (let attempt = 0; ; attempt++) {
      await dragPoint('down', start, mobile);
      await dragPoint('move', point, mobile);
      try {
        await waitStatus(expected, 1800);
        return;
      } catch (error) {
        if (mobile || attempt === 2 || await status() !== 'Chọn vị trí bi chủ') throw error;
        await dragPoint('up', point, false);
        await rendered();
      }
    }
  };
  const screenshot = async (suffix = '') => {
    if (!process.env.BILLIARDS_SCREENSHOT) return;
    await delay(700);
    const { writeFile } = await import('node:fs/promises');
    const capture = await cdp('Page.captureScreenshot', { format: 'png' });
    await writeFile(process.env.BILLIARDS_SCREENSHOT.replace(/\.png$/i, suffix + '.png'), Buffer.from(capture.data, 'base64'));
  };
  const newMatch = async (mode, practice = false) => {
    if (await ev('document.body.classList.contains("at-lobby")')) await click('lobby-' + mode);
    else { await click('pause'); await click('new-match'); }
    await ev('document.querySelector("#select-mode").value = ' + JSON.stringify(mode));
    if (practice) await click('training');
    else await ev('document.querySelector("#start-form").requestSubmit()');
    await until(() => ev('!document.querySelector("dialog").open'), 'menu close');
  };

  await cdp('Runtime.enable');
  const desktopWidth = process.env.BILLIARDS_SCREENSHOT ? 1366 : 930;
  const desktopHeight = process.env.BILLIARDS_SCREENSHOT ? 850 : 670;
  await setting(desktopWidth, desktopHeight, false);
  await cdp('Page.navigate', { url: origin });
  await until(() => ev('!!document.querySelector("#lobby-eight").onclick'), 'lobby ready');
  assert.equal(await ev('document.body.classList.contains("at-lobby")'), true);
  assert.equal(await ev('document.querySelector("canvas") === null'), true);
  if (process.env.BILLIARDS_CAMERA_VIDEO_DIR) {
    const destination = resolve(process.env.BILLIARDS_CAMERA_VIDEO_DIR);
    await mkdir(destination, { recursive: true });
    async function recordShot(mobile, power, name, nearPocket = false) {
      await newMatch('eight', true);
      await click('place-confirm');
      if (nearPocket) {
        await click('pause');
        await click('practice-reset');
        await click('reposition');
        await rendered();
        const point = await tablePoint(0, .33);
        await checkDrag(point, point, mobile, 'Vị trí hợp lệ');
        await dragPoint('up', point, mobile);
        await click('place-confirm');
        const turns = Math.round((Math.PI / 2 - Math.atan2(-.33, .635)) / .012);
        await ev(`(() => {
          const canvas = document.querySelector('canvas');
          for (let i = 0; i < ${turns}; i++) canvas.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowLeft'}));
          window.pocketImpact = false;
          const start = AudioBufferSourceNode.prototype.start;
          AudioBufferSourceNode.prototype.start = function (...args) {
            if (this.buffer?.duration > .18) window.pocketImpact = true;
            return start.apply(this, args);
          };
        })()`);
      }
      await until(() => ev('document.querySelector("#power").getAttribute("aria-disabled") === "false"'), 'power unlocked');
      await delay(750);
      await ev(`(() => {
        const stream = document.querySelector('canvas').captureStream(30);
        const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8', videoBitsPerSecond: 2600000 });
        const chunks = [];
        window.stopCameraRecording = () => new Promise(resolve => {
          recorder.onstop = () => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result.split(',')[1]);
            reader.readAsDataURL(new Blob(chunks, {type: 'video/webm'}));
            stream.getTracks().forEach(track => track.stop());
          };
          recorder.stop();
        });
        recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
        recorder.start();
      })()`);
      await delay(450);
      const slider = await getSlider();
      const pull = nearPocket ? slider.h * power : power === 1 ? slider.h + 1 : 11;
      const y = slider.y + pull;
      if (mobile) {
        await touch('touchStart', [{ x: slider.x, y: slider.y, id: 2 }]);
        await touch('touchMove', [{ x: slider.x, y, id: 2 }]);
      } else {
        await mouse('mousePressed', slider.x, slider.y);
        await mouse('mouseMoved', slider.x, y);
      }
      await until(async () => power === 1 ? (await percent()) === 100 : (await percent()) > 0, 'requested shot power');
      if (mobile) await touch('touchEnd', []);
      else await mouse('mouseReleased', slider.x, y);
      await waitStatus('Bi đang lăn');
      assert.equal(await cameraLabel(), 'Theo bi');
      if (nearPocket) await until(() => ev('window.pocketImpact'), 'cue ball entered the side pocket');
      await delay(power === 1 ? 3600 : 2300);
      const capture = await cdp('Runtime.evaluate', {
        expression: 'window.stopCameraRecording()', returnByValue: true, awaitPromise: true,
      });
      assert.equal(typeof capture.result.value, 'string');
      const bytes = Buffer.from(capture.result.value, 'base64');
      assert.ok(bytes.length > 16000, 'recorded WebM contains gameplay');
      await writeFile(join(destination, name + '.webm'), bytes);
      await waitStatus('Luyện tập', 45000);
      assert.equal(await cameraLabel(), 'Góc ngắm');
    }
    await setting(900, 540, false);
    await recordShot(false, 1, 'may-tinh-de-ba');
    await recordShot(false, .05, 'may-tinh-danh-nhe');
    await setting(667, 375, true);
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await recordShot(true, 1, 'dien-thoai-de-ba');
    await recordShot(true, .05, 'dien-thoai-danh-nhe');
    if (process.env.BILLIARDS_NEAR_POCKET_SHOT === '1') await recordShot(true, .25, 'dien-thoai-bi-gan-lo', true);
    assert.deepEqual(errors, []);
    console.log('Recorded full-power and light shots, with return to aiming, on desktop and mobile.');
  } else {
  browserChecks: {
  if (process.env.BILLIARDS_VISUALS_ONLY === '1') break browserChecks;
  await ev(`(() => {
    window.audioAudit = { contexts: new Set(), impactStarts: 0, loopStarts: 0, decoded: 0, pans: 0, firstImpact: null };
    window.inputAudit = [];
    for (const name of ['blur', 'visibilitychange', 'pointerdown', 'pointerup', 'pointercancel', 'lostpointercapture', 'webglcontextlost']) {
      window.addEventListener(name, e => {
        window.inputAudit.push([name, e.target?.id || e.target?.nodeName || 'window', e.pointerId]);
      }, true);
    }
    const audit = window.audioAudit;
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      audit.contexts.add(this.context);
      if (this.loop) audit.loopStarts++;
      else {
        audit.impactStarts++;
        audit.firstImpact ??= { duration: this.buffer.duration, signal: this.buffer.getChannelData(0).some(v => Math.abs(v) > .01) };
      }
      return start.apply(this, args);
    };
    const decode = AudioContext.prototype.decodeAudioData;
    AudioContext.prototype.decodeAudioData = function (...args) {
      audit.contexts.add(this);
      return decode.apply(this, args).then(buffer => {
        audit.decoded++;
        return buffer;
      });
    };
    const stereo = AudioContext.prototype.createStereoPanner;
    AudioContext.prototype.createStereoPanner = function () {
      audit.pans++;
      return stereo.call(this);
    };
    window.workerResults = [];
    window.workerErrors = [];
    window.Worker = class extends Worker {
      constructor(url, options) {
        super(url, options);
        this.addEventListener('message', event => {
          window.workerResults.push(structuredClone(event.data));
          if (window.forceAiMiss) {
            event.data.plan.position = { x: -.9, z: .3 };
            event.data.plan.shot = { angle: Math.PI, power: .14, side: 0, vertical: 0, elevation: 0 };
          }
        });
        this.addEventListener('error', event => window.workerErrors.push(event.message));
      }
    };
  })()`);
  await click('lobby-eight');
  await ev('document.querySelector("#start-form").requestSubmit()');
  await until(() => ev('!document.body.classList.contains("at-lobby")'), 'entered a match from the lobby');
  await until(() => ev('Boolean(document.querySelector("canvas"))'), 'WebGL canvas');
  await waitStatus('Chọn vị trí bi chủ');
  assert.equal(await ev(`(() => {
    const r = document.querySelector("canvas").getBoundingClientRect();
    return document.querySelector("#lobby").hidden && !document.querySelector(".site-head,.titlebar,.rackbar") &&
      r.left === 0 && r.top === 0 && r.width === innerWidth && r.height === innerHeight;
  })()`), true);
  await screenshot('-high');
  await setting(930, 670, false);
  await openSettings();
  await ev('document.querySelector("#graphics").value = "low"');
  await click('save-prefs');
  await until(() => ev('window.innerWidth === 930 && !document.querySelector("dialog").open'), 'desktop viewport resized');
  await rendered();
  await click('pause');
  const guideControl = await ev(`(() => {
    const r = document.querySelector('#guide').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await mouse('mousePressed', guideControl.x, guideControl.y);
  await mouse('mouseReleased', guideControl.x, guideControl.y);
  await until(() => ev('audioAudit.decoded === 5 && [...audioAudit.contexts].some(context => context.state === "running")'),
    'trusted click opens Web Audio and decodes recordings');
  assert.equal(await ev('audioAudit.loopStarts + audioAudit.impactStarts'), 0);
  await click('guide');
  await click('dialog-close');
  assert.equal(await cameraLabel(), 'Toàn bàn');
  assert.equal(await powerLocked(), true);
  const opening = await tablePoint(-.88, .01);
  const outsideKitchen = await tablePoint(0, -.09);
  await checkDrag(opening, opening, false, 'Vị trí hợp lệ');
  await dragPoint('move', outsideKitchen, false);
  await waitStatus('Vị trí không hợp lệ');
  await screenshot('-invalid');
  await dragPoint('up', outsideKitchen, false);
  await waitStatus('Chọn vị trí bi chủ');
  for (const point of [opening, await tablePoint(-.77, .02)]) {
    await dragPoint('down', point, false);
    await waitStatus('Vị trí hợp lệ');
    await dragPoint('up', point, false);
    await waitStatus('Chọn vị trí bi chủ');
    assert.equal(await powerLocked(), true);
    assert.equal(await cameraLabel(), 'Toàn bàn');
  }
  await screenshot('-kitchen');
  await click('place-confirm');
  await waitStatus('Lượt của bạn');
  assert.equal(await cameraLabel(), 'Góc ngắm');
  assert.equal(await ev('document.querySelector("#human-avatar").textContent'), 'B');
  assert.equal(await ev('document.querySelector("#target-ball").hidden'), true);
  assert.equal(await powerLocked(), false);
  await screenshot();
  let desktop = await getSlider();
  for (let attempt = 0; ; attempt++) {
    await mouse('mousePressed', desktop.x, desktop.y);
    await rendered();
    await mouse('mouseMoved', desktop.x, desktop.y + desktop.h * .50);
    try {
      await until(async () => (await percent()) >= 45 && (await percent()) <= 60, 'mouse pull reaches approximately 50%', 1800);
      break;
    } catch (error) {
      const hit = await ev(`document.elementFromPoint(${desktop.x}, ${desktop.y})?.outerHTML.slice(0, 180)`);
      if (attempt === 2 || (await percent()) !== 0) throw new Error(error.message + ' hit: ' + hit +
        ' input: ' + JSON.stringify(await ev('window.inputAudit?.slice(-12)')));
      await mouse('mouseReleased', desktop.x, desktop.y);
      await rendered();
      desktop = await getSlider();
    }
  }
  await mouse('mouseMoved', desktop.x, desktop.y);
  await mouse('mouseReleased', desktop.x, desktop.y);
  assert.equal(await status(), 'Lượt của bạn');
  assert.equal(await percent(), 0);

  await mouse('mousePressed', desktop.x, desktop.y);
  await mouse('mouseMoved', desktop.x, desktop.y + 6);
  await mouse('mouseReleased', desktop.x, desktop.y + 6);
  await waitStatus('Bi đang lăn');
  assert.equal(await cameraLabel(), 'Theo bi');
  await until(() => ev(`audioAudit.decoded === 5 && audioAudit.impactStarts > 0 && audioAudit.pans > 0 &&
    [...audioAudit.contexts].some(context => context.state === "running")`), 'loaded recordings and running spatial Web Audio');
  assert.deepEqual(await ev('({ loops: audioAudit.loopStarts, impacts: audioAudit.impactStarts, cleanCue: audioAudit.firstImpact.signal && audioAudit.firstImpact.duration <= .093 })'),
    { loops: 0, impacts: 1, cleanCue: true });
  await delay(275);
  assert.equal(await status(), 'Bi đang lăn');
  assert.equal(await ev('audioAudit.loopStarts + audioAudit.impactStarts'), 1);
  console.log('Audio. Five recordings decoded, one short cue impact and silence while the cue ball rolls freely.');
  assert.equal(await percent(), 0);
  assert.equal(await ev('document.querySelector("#power").getAttribute("aria-disabled")'), 'true');
  await waitStatus('AI đang chọn cú đánh', 45000);
  assert.equal(await ev('document.querySelector("#power").getAttribute("aria-disabled")'), 'true');
  await until(() => ev('window.workerResults.length || window.workerErrors.length'),
    'response from production Worker', 22000);
  assert.deepEqual(await ev('window.workerErrors'), []);
  assert.ok(await ev('window.workerResults.some(result => result.plan.shot.power > 0)'));
  await waitStatus('Bi đang lăn', 28000);
  assert.equal(await ev('document.querySelector("#power").getAttribute("aria-disabled")'), 'true');
  console.log('Mouse. Pull strength, cancel at 0%, release to shoot, lock during motion, real Worker AI shot.');

  await setting(844, 390, true);
  await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await newMatch('three', true);
  await waitStatus('Luyện tập');
  await until(() => ev('document.documentElement.classList.contains("mobile-game")'), 'mobile gaming HUD');
  for (const [width, height] of [[667, 375], [932, 430], [390, 844], [844, 390]]) {
    await setting(width, height, true);
    await rendered();
    const layout = await ev(`(() => {
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const c = box('canvas'), safe = box('#table-frame'), slider = box('#power'), spin = box('#spin'),
        score = box('#scoreboard'), arena = box('#arena'), turn = box('.turn-note');
      return { fit: safe.left >= spin.right && safe.right <= slider.left && safe.top >= score.bottom &&
        safe.bottom <= turn.top && Math.abs(arena.height - innerHeight) < 2 &&
        c.left === 0 && c.top === 0 && Math.abs(c.width - innerWidth) < 2 && Math.abs(c.height - innerHeight) < 2,
        rotate: getComputedStyle(document.querySelector('.rotate-guide')).display !== 'none' &&
          box('.rotate-guide').bottom <= safe.top,
        scroll: document.documentElement.scrollHeight - innerHeight };
    })()`);
    assert.deepEqual(layout, { fit: true, rotate: width < height, scroll: 0 });
  }
  await openSettings();
  await ev('document.querySelector("#touch-sensitivity").value = "1.4"');
  await click('save-prefs');
  assert.equal(await ev('JSON.parse(localStorage.getItem("md-options-v1")).touchSensitivity'), 1.4);
  await click('pause');
  await click('pause-home');
  assert.equal(await ev('document.body.classList.contains("at-lobby")'), true);
  await click('lobby-shop');
  await ev('document.querySelector(\'[name="cloth"][value="1"]\').checked = true');
  await ev('document.querySelector("#shop-form").requestSubmit()');
  assert.equal(await ev('JSON.parse(localStorage.getItem("md-appearance-v1")).cloth'), 1);
  await click('lobby-shop');
  await ev('document.querySelector(\'[name="cloth"][value="0"]\').checked = true');
  await ev('document.querySelector("#shop-form").requestSubmit()');
  await click('lobby-resume');
  await waitStatus('Luyện tập');
  assert.equal(await ev('document.querySelector("#arena").dataset.mode'), 'three');
  const point = (x, id) => ({ x, y: 194, id });
  await touch('touchStart', [point(340, 0)]);
  await touch('touchStart', [point(340, 0), point(450, 1)]);
  await touch('touchMove', [point(310, 0), point(480, 1)]);
  await touch('touchEnd', []);
  assert.ok(await ev('JSON.parse(localStorage.getItem("md-options-v1")).distance < 1.43'));
  const mobile = await getSlider();
  const contact = (d, id = 2) => ({ x: mobile.x, y: mobile.y + d, id });
  await touch('touchStart', [contact(0)]);
  await touch('touchMove', [contact(mobile.h * .48)]);
  await until(async () => (await percent()) >= 40, 'touch pull reaches 40%');
  await touch('touchCancel', []);
  assert.equal(await percent(), 0);
  assert.equal(await status(), 'Luyện tập');
  await touch('touchStart', [contact(0)]);
  await touch('touchMove', [contact(mobile.h * .22)]);
  await touch('touchEnd', []);
  await waitStatus('Bi đang lăn');
  assert.equal(await percent(), 0);
  const sample = await cdp('Runtime.evaluate', {
    expression: `new Promise(resolve => {
      let frames = 0;
      const start = performance.now();
      function sample(now) {
        frames++;
        if (now - start >= 1400) resolve(Math.round(frames * 1000 / (now - start)));
        else requestAnimationFrame(sample);
      }
      requestAnimationFrame(sample);
    })`, awaitPromise: true, returnByValue: true,
  });
  assert.ok(sample.result.value >= 1);
  console.log('Touch. Single release shot, running Web Audio, landscape emulation with software WebGL at ~' + sample.result.value + ' FPS.');

  await newMatch('libre', true);
  assert.equal(await ev('document.querySelector("#arena").dataset.mode'), 'libre');
  while (await cameraLabel() !== 'Toàn bàn') await click('camera');
  await click('camera');
  assert.equal(await cameraLabel(), 'Góc ngắm');
  await click('camera');
  assert.equal(await cameraLabel(), 'Theo bi');
  await click('camera');
  assert.equal(await cameraLabel(), 'Toàn bàn');
  await screenshot('-top');
  await click('camera');
  assert.equal(await cameraLabel(), 'Góc ngắm');
  await click('pause');
  await click('guide');
  assert.equal(await ev('document.querySelector("#guide").getAttribute("aria-pressed")'), 'false');
  await click('guide');
  await click('dialog-close');

  const verifyAroundTable = async mobile => {
    const edgeX = 1.358, edgeZ = .648;
    const spots = [
      [-edgeX, .13], [edgeX, .13], [.25, -edgeZ], [.25, edgeZ],
      [-edgeX, -edgeZ], [-edgeX, edgeZ], [edgeX, -edgeZ], [edgeX, edgeZ],
      [0, .12],
    ];
    for (const [i, [x, z]] of spots.entries()) {
      await click('pause');
      await click('practice-reset');
      await click('reposition');
      await waitStatus('Chọn vị trí bi chủ');
      await until(() => ev('!document.querySelector("dialog").open'), 'practice placement dialog closed');
      await rendered();
      const point = await tablePoint(x, z, true);
      await checkDrag(await tablePoint(x * .86, z * .86, true), point, mobile, 'Vị trí hợp lệ');
      await dragPoint('up', point, mobile);
      await waitStatus('Chọn vị trí bi chủ');
      assert.equal(await powerLocked(), true);
      if (mobile) assert.equal(await ev('document.querySelector("#power").getBoundingClientRect().width'), 0);
      await click('place-confirm');
      assert.equal(await status(), 'Luyện tập', 'placement at ' + [x, z] + ' on ' + (mobile ? 'mobile' : 'desktop'));
      assert.equal(await cameraLabel(), 'Góc ngắm');
      if ([0, 4, 8].includes(i)) await screenshot(`-${mobile ? 'touch' : 'mouse'}-${i}`);
    }
    console.log((mobile ? 'Mobile touch' : 'Desktop mouse') + '. Aim view after placing the cue ball by all four rails, all four corners and back at the center.');
  };
  await verifyAroundTable(true);
  await setting(930, 670, false);
  await cdp('Emulation.setTouchEmulationEnabled', { enabled: false });
  await until(() => ev('window.innerWidth === 930'), 'desktop metrics restored');
  // Clear the emulated input state before starting a new mouse gesture.
  await mouse('mouseReleased', 0, 0);
  await rendered();
  await verifyAroundTable(false);
  await newMatch('nine');
  assert.equal(await ev('document.querySelector("#arena").dataset.mode'), 'nine');
  await click('place-confirm');
  assert.equal(await ev('document.querySelector("#target-label").textContent'), 'Bi mục tiêu · 1');
  assert.equal(await ev('document.querySelector("#target-ball:not([hidden])").textContent'), '1');
  await rendered();
  await ev('window.forceAiMiss = true; document.querySelector("#power").focus()');
  const arrow = { key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 };
  await cdp('Input.dispatchKeyEvent', { type: 'keyDown', ...arrow });
  await until(async () => await percent() === 5, 'keyboard charges the nine-ball test shot');
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...arrow });
  await waitStatus('Bi đang lăn');
  await waitStatus('AI đang chọn cú đánh', 45000);
  await waitStatus('Chọn vị trí bi chủ', 45000);
  assert.equal(await ev('document.querySelector("#table-message").textContent'), 'Đối thủ phạm lỗi – Bạn được quyền đặt bi cái');
  assert.equal(await cameraLabel(), 'Toàn bàn');
  assert.equal(await powerLocked(), true);
  await rendered();
  const ballInHand = await tablePoint(.21, .10);
  for (const bad of [await tablePoint(.535, 0), await tablePoint(0, -.619), await tablePoint(-1.28, .18)]) {
    await checkDrag(ballInHand, bad, false, 'Vị trí không hợp lệ');
    await dragPoint('up', bad, false);
    await waitStatus('Chọn vị trí bi chủ');
    assert.equal(await powerLocked(), true);
  }
  await setting(844, 390, true);
  await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await rendered();
  const touchTarget = await tablePoint(.21, .10);
  await dragPoint('down', await tablePoint(-.85, .1), true);
  await dragPoint('move', touchTarget, true);
  await waitStatus('Vị trí hợp lệ');
  await dragPoint('up', touchTarget, true);
  await waitStatus('Chọn vị trí bi chủ');
  await screenshot('-ball-in-hand');
  await click('place-confirm');
  await waitStatus('Lượt của bạn');
  assert.equal(await cameraLabel(), 'Góc ngắm');
  assert.equal(await powerLocked(), false);
  console.log('Pool placement. Head string, valid drag and retry, opponent foul, occupied/pocket/rail rejection, power unlock only after confirmation.');
  assert.equal(await ev('document.documentElement.scrollWidth <= window.innerWidth'), true);
  assert.deepEqual(errors, []);
  assert.equal(await ev('audioAudit.loopStarts'), 0);
  console.log('Production loaded under /billiards/. All modes, camera, aim guide and horizontal layout verified.');
  }

  if (process.env.BILLIARDS_SCREENSHOTS_DIR) {
    const destination = resolve(process.env.BILLIARDS_SCREENSHOTS_DIR);
    await mkdir(destination, { recursive: true });
    const save = async name => {
      await rendered();
      await delay(/toan-ban|goc-ngam|ngam-sat-bang/.test(name) ? 1450 : 700);
      await rendered();
      const result = await cdp('Page.captureScreenshot', { format: 'png' });
      await writeFile(join(destination, name + '.png'), Buffer.from(result.data, 'base64'));
    };
    const quality = async value => {
      await openSettings();
      await ev('document.querySelector("#graphics").value = ' + JSON.stringify(value));
      await click('save-prefs');
      await until(() => ev('!document.querySelector("dialog").open'), 'settings closed for screenshot');
    };
    const fullBreak = async mobile => {
      while (await cameraLabel() !== 'Góc ngắm') await click('camera');
      const slider = await getSlider();
      const release = slider.y + slider.h + 1;
      if (mobile) {
        await touch('touchStart', [{ x: slider.x, y: slider.y, id: 2 }]);
        await touch('touchMove', [{ x: slider.x, y: release, id: 2 }]);
        await until(async () => (await percent()) === 100, 'mobile full break charged');
        await touch('touchEnd', []);
      } else {
        await mouse('mousePressed', slider.x, slider.y);
        await mouse('mouseMoved', slider.x, release);
        await until(async () => (await percent()) === 100, 'desktop full break charged');
        await mouse('mouseReleased', slider.x, release);
      }
      await waitStatus('Bi đang lăn');
      assert.equal(await cameraLabel(), 'Theo bi');
      await save(mobile ? '19-de-ba-100-mobile' : '18-de-ba-100-desktop');
      await until(async () => (await status()) !== 'Bi đang lăn', 'break settled', 45000);
      assert.equal(await cameraLabel(), 'Góc ngắm');
    };
    const pocketsOnly = process.env.BILLIARDS_POCKETS_ONLY === '1';
    const mobileShots = process.env.BILLIARDS_MOBILE_SHOTS === '1';
    if (!pocketsOnly) {
    await setting(844, 390, true);
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await cdp('Page.navigate', { url: origin });
    await until(() => ev('!!document.querySelector("#lobby-eight").onclick && document.body.classList.contains("at-lobby")'), 'landscape lobby');
    await save('17-sanh-chinh-mobile');
    if (mobileShots) {
      await cdp('Emulation.setTouchEmulationEnabled', { enabled: false });
      await setting(1280, 720, false);
      await newMatch('eight');
      await click('place-confirm');
      await quality('high');
      await save('01-desktop-goc-ngam');
      while (await cameraLabel() !== 'Toàn bàn') await click('camera');
      await save('02-desktop-toan-ban');
      await click('camera');
      await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    }
    if (!mobileShots) {
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: false });
    await setting(1280, 800, false);
    await newMatch('eight');
    await click('place-confirm');
    await quality('high');
    while (await cameraLabel() !== 'Góc ngắm') await click('camera');
    await save('01-pool-8-bi-goc-ngam');
    while (await cameraLabel() !== 'Toàn bàn') await click('camera');
    await save('02-pool-8-bi-toan-ban');
    await newMatch('eight', true);
    await rendered();
    await delay(700);
    const railPoint = await tablePoint(-1.234, .075);
    await dragPoint('down', railPoint, false);
    await waitStatus('Vị trí hợp lệ');
    await dragPoint('up', railPoint, false);
    await click('place-confirm');
    while (await cameraLabel() !== 'Góc ngắm') await click('camera');
    assert.equal(await cameraLabel(), 'Góc ngắm');
    await save('08-ngam-sat-bang');
    const slider = await getSlider();
    await mouse('mousePressed', slider.x, slider.y);
    await mouse('mouseMoved', slider.x, slider.y + slider.h * .72);
    await mouse('mouseReleased', slider.x, slider.y + slider.h * .72);
    await waitStatus('Bi đang lăn');
    assert.equal(await cameraLabel(), 'Theo bi');
    await save('09-camera-theo-bi');
    await newMatch('eight', true);
    await click('place-confirm');
    await fullBreak(false);
    await newMatch('nine');
    await click('place-confirm');
    await click('camera');
    await save('03-pool-9-bi-toan-ban');
    await setting(900, 450, true);
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    await newMatch('libre', true);
    await quality('medium');
    await click('camera');
    await save('04-libre-ngang-toan-ban');
    await newMatch('three', true);
    await save('05-carom-3-bang-ngang-goc-ngam');
    }
    await setting(667, 375, true);
    await newMatch('eight');
    await save('14-mobile-ngang-dat-bi');
    await click('place-confirm');
    while (await cameraLabel() !== 'Góc ngắm') await click('camera');
    if (mobileShots) {
      await quality('medium');
      await save('03-mobile-ngang-goc-ngam');
      await quality('low');
      await save('04-mobile-ngang-muc-thap');
      await quality('high');
      await save('05-mobile-ngang-muc-cao');
      await quality('medium');
    } else {
      await quality('medium');
      await save('15-mobile-ngang-thi-dau');
      await newMatch('eight', true);
      await click('place-confirm');
      await fullBreak(true);
    }
    await setting(390, 844, true);
    await save('16-mobile-doc-huong-dan');
    }

    const { createServer: createViteServer } = await import('vite');
    galleryServer = await createViteServer({
      server: { host: '127.0.0.1', port: 0 }, optimizeDeps: { noDiscovery: true, include: [] }, logLevel: 'error',
    });
    await galleryServer.listen();
    const gallery = 'http://127.0.0.1:' + galleryServer.httpServer.address().port + '/tests/visuals.html';
    await setting(1280, 800, false);
    await cdp('Emulation.setTouchEmulationEnabled', { enabled: false });
    for (const [name, view] of [['06-can-canh-sau-lo', 'pockets'], ['07-bo-bi-pool', 'balls'], ['10-than-va-chan-ban', 'cabinet'],
      ['11-sau-lo-collider', 'pockets-top'], ['12-mat-cat-sau-lo', 'pockets-section']]) {
      if (pocketsOnly && (view === 'balls' || view === 'cabinet')) continue;
      if (mobileShots && view !== 'balls') continue;
      await cdp('Page.navigate', { url: gallery + '?view=' + view });
      await until(() => ev('document.body?.dataset.rendered === "true"'), '3D gallery ' + view);
      if (view === 'balls') {
        assert.equal(await ev('document.body.dataset.rotationVerified'), 'true');
        assert.equal(await ev('document.body.dataset.occlusionVerified'), 'true');
        assert.equal(await ev('document.body.dataset.mobileFrustumVerified'), 'true');
      } else if (view.startsWith('pockets')) {
        assert.equal(await ev('document.body.dataset.pocketsVerified'), 'true');
      }
      await save(name);
    }
    if (!mobileShots) {
      await setting(900, 450, true);
      await cdp('Page.navigate', { url: gallery + '?view=pockets' });
      await until(() => ev('document.body?.dataset.rendered === "true"'), 'landscape pocket gallery');
      assert.equal(await ev('document.body.dataset.pocketsVerified'), 'true');
      await save('13-sau-lo-dien-thoai-ngang');
    }
    assert.deepEqual(errors, []);
    console.log('Captured ' + (pocketsOnly ? 4 : mobileShots ? 6 : 19) + ' WebGL screenshots in ' + destination);
  }
  }
} finally {
  await galleryServer?.close();
  socket?.close();
  chrome.kill();
  server.close();
  await delay(500);
  await rm(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 }).catch(() => {});
}
