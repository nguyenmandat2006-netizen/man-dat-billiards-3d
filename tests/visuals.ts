import * as T from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { makeBall, pocketThroat, step, strike, tableFor, type Event } from '../src/physics.ts';
import { Scene, type View } from '../src/scene.ts';
import { buildTableModel, tableFootprint } from '../src/table-model.ts';
import { ballMaterial, contactMap } from '../src/table-textures.ts';

const width = innerWidth, height = innerHeight;
const renderer = new T.WebGLRenderer({ antialias: true });
renderer.setSize(width, height);
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
renderer.toneMapping = T.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.12;
document.body.prepend(renderer.domElement);

const scene = new T.Scene();
const pmrem = new T.PMREMGenerator(renderer);
const room = new RoomEnvironment();
scene.environment = pmrem.fromScene(room, .075).texture;
scene.environmentIntensity = .58;
room.dispose();
pmrem.dispose();

const light = new T.DirectionalLight(0xffecd4, 1.65);
light.position.set(-1, 3, -.6);
scene.add(light, new T.HemisphereLight(0xe8f5ef, 0x413025, 1.1));
scene.background = new T.Color('#14221b');
const table = tableFor('eight');
const model = buildTableModel(table);
for (const mat of [model.cloth, model.cushion]) {
  mat.normalMap = model.maps.normal;
  mat.roughnessMap = model.maps.roughness;
  mat.normalScale.setScalar(.3);
}
model.wood.clearcoat = .34;
scene.add(model.group);

const labels = document.getElementById('labels')!;
const view = new URLSearchParams(location.search).get('view');
if (view === 'cabinet') {
  const floor = new T.Mesh(new T.PlaneGeometry(30, 30),
    new T.MeshStandardMaterial({ color: '#303633', roughness: .94 }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -.785;
  scene.add(floor);
  const camera = new T.PerspectiveCamera(38, width / height, .02, 24);
  camera.position.set(-2.47, 1.04, 2.69);
  camera.lookAt(0, -.26, 0);
  renderer.render(scene, camera);
} else if (view === 'balls') {
  const camera = new T.PerspectiveCamera(32, width / height, .01, 10);
  camera.position.set(0, .78, .49);
  camera.lookAt(0, .006, .014);
  const geometry = new T.SphereGeometry(table.r, 48, 32);
  const shadeGeometry = new T.PlaneGeometry(.082, .082);
  const shadeMaterial = new T.MeshBasicMaterial({ map: contactMap(), transparent: true, depthWrite: false });
  for (let id = 0; id <= 15; id++) {
    const n = id ? id - 1 : 15;
    const x = (n % 8 - 3.5) * .090, z = n < 8 ? -.067 : .059;
    const mesh = new T.Mesh(geometry, ballMaterial(id, true));
    mesh.rotation.set(-.98, 0, 0);
    mesh.position.set(x, table.r, z);
    scene.add(mesh);
    const shade = new T.Mesh(shadeGeometry, shadeMaterial);
    shade.rotation.x = -Math.PI / 2; shade.position.set(x, .001, z); scene.add(shade);
  }
  renderer.render(scene, camera);
  const holder = document.createElement('div');
  holder.style.cssText = 'position:fixed;left:-100px;width:48px;height:48px';
  const safeFrame = document.createElement('div');
  safeFrame.style.cssText = 'position:absolute;inset:0';
  holder.append(safeFrame);
  document.body.append(holder);
  const game = new Scene(holder, false, safeFrame);
  game.settings('low');
  const sample = makeBall(1, 0, 0, table);
  game.reset(table, [sample]);
  const orientations: T.Quaternion[] = [];
  const decals: T.Texture[] = [];
  game.renderer.render = world => world.traverse(item => {
    if (item instanceof T.Mesh && item.material instanceof T.MeshPhysicalMaterial &&
      item.geometry instanceof T.SphereGeometry && item.geometry.parameters.radius === table.r && item.material.map) {
      orientations.push(item.quaternion.clone());
      decals.push(item.material.map);
    }
  });
  const show = () => game.render([sample], sample, { angle: 0, power: 0, side: 0, vertical: 0, elevation: 0 },
    'top', 1.44, .45, 1 / 60, false, false, 0, null, undefined, null);
  show();
  sample.rx = .63;
  game.roll([sample], .026);
  show();
  const rotation = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, -1), sample.rx / table.r * .026);
  document.body.dataset.rotationVerified = String(orientations.length === 2 && decals[0] === decals[1] &&
    orientations[0].premultiply(rotation).angleTo(orientations[1]) < 1e-6);
  game.settings('high');
  let clearViews = 0;
  game.renderer.render = (world, eye) => {
    world.updateMatrixWorld(true);
    const fixtures = world.getObjectByName('Ceiling fixture models')!;
    const perimeter = world.getObjectByName('Perimeter architecture')!;
    const protectedArea = new T.Box3(new T.Vector3(-3.12, -.76, -3.80), new T.Vector3(3.12, 15, 3.80));
    let clear = fixtures.children.length > 0;
    fixtures.traverse(item => {
      if (item instanceof T.Mesh) clear &&= !eye.layers.test(item.layers) && !item.castShadow;
    });
    perimeter.traverse(item => {
      if (item instanceof T.Mesh) clear &&= !new T.Box3().setFromObject(item).intersectsBox(protectedArea) && !item.castShadow;
    });
    const lamps = world.getObjectsByProperty('name', 'Table downlight');
    if (clear && lamps.length === 3 && lamps.every(lamp => lamp.visible && eye.layers.test(lamp.layers))) clearViews++;
  };
  for (const view of ['aim', 'top', 'follow'] satisfies View[]) {
    game.render([sample], sample, { angle: 0, power: 0, side: 0, vertical: 0, elevation: 0 },
      view, 1.44, .45, 1 / 60, false, false, 0, null, undefined, null);
  }
  document.body.dataset.occlusionVerified = String(clearViews === 3);
  let checkedFrustums = 0;
  let cameraFramingVerified = true;
  let activeView: View = 'top';
  const footprint = tableFootprint(table);
  game.renderer.render = (_world, eye) => {
    eye.updateMatrixWorld();
    const points = activeView === 'top'
      ? [-footprint.x, footprint.x].flatMap(x => [-footprint.z, footprint.z].map(z => new T.Vector3(x, .054, z)))
      : [new T.Vector3(sample.x, table.r, sample.z), new T.Vector3(sample.x + .32, table.r, sample.z)];
    if (activeView === 'aim') {
      cameraFramingVerified &&= eye.position.y < .95 && Math.abs(eye.position.z - sample.z) < 1e-6 &&
        Math.abs(eye.getWorldDirection(new T.Vector3()).z) < 1e-6;
    }
    if (activeView === 'follow') {
      const facing = eye.getWorldDirection(new T.Vector3());
      cameraFramingVerified &&= eye.position.y > 1.0 && eye.position.y < 1.37 &&
        -facing.y > .48 && -facing.y < .65 && eye.position.length() < 2.25;
    }
    for (const point of points) {
      point.project(eye);
      const screenX = (point.x + 1) * holder.clientWidth / 2;
      const screenY = (1 - point.y) * holder.clientHeight / 2;
      cameraFramingVerified &&= screenX >= safeFrame.offsetLeft && screenX <= safeFrame.offsetLeft + safeFrame.offsetWidth &&
        screenY >= safeFrame.offsetTop && screenY <= safeFrame.offsetTop + safeFrame.offsetHeight && Math.abs(point.z) <= 1;
    }
    checkedFrustums++;
  };
  for (const [width, height, mobile] of [[1366, 768, false], [667, 375, true], [390, 844, true]] as const) {
    game.mobileLayout(mobile);
    holder.style.width = width + 'px'; holder.style.height = height + 'px';
    safeFrame.style.inset = '53px 54px 48px 68px';
    for (const view of ['top', 'follow', 'aim'] satisfies View[]) {
      activeView = view;
      game.snapView();
      game.render([sample], sample, { angle: 0, power: 0, side: 0, vertical: 0, elevation: 0 },
        view, 1.44, .45, 1 / 60, false, false, 0, null, undefined, null);
    }
  }
  document.body.dataset.mobileFrustumVerified = String(cameraFramingVerified && checkedFrustums === 9);
  game.renderer.dispose();
  holder.remove();
} else {
  const names = ['Góc trái trên', 'Giữa trên', 'Góc phải trên', 'Góc trái dưới', 'Giữa dưới', 'Góc phải dưới'];
  const camera = new T.PerspectiveCamera(38, width * 2 / (height * 3), .01, 10);
  const top = view === 'pockets-top', section = view === 'pockets-section';
  renderer.setScissorTest(true);
  const w = Math.floor(width / 3), h = Math.floor(height / 2);
  let pocketsVerified = true;
  const ballGeometry = new T.SphereGeometry(table.r, 40, 28);
  const referenceBall = new T.Mesh(ballGeometry, ballMaterial(13, true));
  table.pockets.forEach((p, i) => {
    const angle = p.side ? new T.Vector2(0, Math.sign(p.z)) : new T.Vector2(Math.sign(p.x), Math.sign(p.z)).normalize();
    for (const [power, offset] of [[.14, 0], [.14, -.045], [.14, .045], [.5, 0], [.5, -.07], [.5, .07], [1, 0], [1, -.09], [1, .09]]) {
      const distance = power < .2 ? .18 : .33;
      const ball = makeBall(0, p.x - angle.x * distance + angle.y * offset,
        p.z - angle.y * distance - angle.x * offset, table);
      strike(ball, { angle: Math.atan2(angle.y, angle.x), power, side: 0, vertical: 0, elevation: 0 }, table);
      const events: Event[] = [];
      for (let frame = 0; frame < 600 && ball.state !== 'gone'; frame++) step([ball], table, event => events.push(event));
      pocketsVerified &&= !events.some(event => event.kind === 'off') &&
        (offset === 0 ? events.some(event => event.kind === 'pocket' && event.other === i) :
          events.some(event => event.kind === 'rail' || event.kind === 'pocket'));
    }
    const rear = makeBall(0, p.x + angle.x * (p.radius + .008), p.z + angle.y * (p.radius + .008), table);
    const rearEvents: Event[] = [];
    for (let frame = 0; frame < 120 && rear.state !== 'gone'; frame++) step([rear], table, event => rearEvents.push(event));
    pocketsVerified &&= rear.state === 'gone' && rearEvents.some(event => event.kind === 'tray' && event.other === i);
    const px = i % 3 * w + 2, py = (i < 3 ? h : 0) + 2;
    renderer.setViewport(px, py, w - 4, h - 4);
    renderer.setScissor(px, py, w - 4, h - 4);
    const overlays: T.Object3D[] = [];
    if (!section) {
      referenceBall.position.set(p.x - angle.x * .117, table.r, p.z - angle.y * .117);
      scene.add(referenceBall);
    }
    if (top) {
      camera.up.set(0, 0, -1);
      camera.position.set(p.x, .62, p.z);
      camera.lookAt(p.x, 0, p.z);
      const wall = p.walls.flatMap(({ a, b, height }) => [a.x, height + .002, a.z, b.x, height + .002, b.z]);
      const throat = Array.from({ length: 64 }, (_, n) => {
        const a = n / 64 * Math.PI * 2, x = Math.cos(a), z = Math.sin(a), r = pocketThroat(p, x, z);
        return new T.Vector3(p.x + x * r, .001, p.z + z * r);
      });
      overlays.push(new T.LineSegments(new T.BufferGeometry().setAttribute('position', new T.Float32BufferAttribute(wall, 3)),
        new T.LineBasicMaterial({ color: '#ffae49', depthTest: false })),
      new T.LineLoop(new T.BufferGeometry().setFromPoints(throat), new T.LineBasicMaterial({ color: '#70edff', depthTest: false })));
      overlays.forEach(item => { item.renderOrder = 10; scene.add(item); });
    } else if (section) {
      const normal = new T.Vector3(-angle.y, 0, angle.x);
      const point = new T.Vector3(p.x, 0, p.z);
      renderer.clippingPlanes = [new T.Plane().setFromNormalAndCoplanarPoint(normal, point)];
      camera.position.copy(point).addScaledVector(normal, -.39).add(new T.Vector3(-angle.x * .075, .077, -angle.y * .075));
      camera.lookAt(p.x, -.081, p.z);
    } else {
      camera.position.set(p.x - angle.x * .29, .152, p.z - angle.y * .29);
      camera.lookAt(p.x, -.009, p.z);
    }
    renderer.render(scene, camera);
    scene.remove(...overlays);
    labels.appendChild(document.createElement('span')).textContent = names[i];
  });
  labels.hidden = false;
  document.body.dataset.pocketsVerified = String(pocketsVerified);
}
document.body.dataset.rendered = 'true';
