import * as T from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { CameraMotion, FollowFocus, type CameraSample } from './camera-motion.ts';
import { aimPoint, cueOpacity, cushionProximity } from './aim-view.ts';
import type { Ball, Shot, Table } from './physics.ts';
import { buildTableModel, tableFootprint } from './table-model.ts';
import { catalog, original, type Appearance } from './appearance.ts';
import { ballMaterial, contactMap } from './table-textures.ts';

export type View = 'aim' | 'top' | 'follow';
export type PlacementPreview = { x: number; z: number; valid: boolean; kitchen: boolean };
export type Quality = 'low' | 'medium' | 'high';
const PI = Math.PI;
const CEILING_DECOR_LAYER = 2;
const UP = new T.Vector3(0, 1, 0);
const reusableBox = new T.BoxGeometry();
const spheres = new Map<string, T.SphereGeometry>();
const mat = (color: string | number, roughness = .68, metalness = 0) => new T.MeshStandardMaterial({ color, roughness, metalness });

function sphere(radius: number, quality: Quality) {
  const key = radius + ':' + quality;
  const cached = spheres.get(key);
  if (cached) return cached;
  const segments = { low: [24, 16], medium: [32, 22], high: [40, 28] }[quality];
  const geometry = new T.SphereGeometry(radius, segments[0], segments[1]);
  geometry.userData.retained = true;
  spheres.set(key, geometry);
  return geometry;
}

function texture(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void) {
  const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
  draw(canvas.getContext('2d')!);
  const tx = new T.CanvasTexture(canvas);
  tx.colorSpace = T.SRGBColorSpace;
  tx.anisotropy = 4;
  return tx;
}
function grain(color: string, wood = false, contrast = 1) {
  const size = wood ? 512 : 256;
  const tx = texture(size, size, c => {
    c.fillStyle = color; c.fillRect(0, 0, size, size);
    const pixels = c.getImageData(0, 0, size, size), data = pixels.data;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = x / size * 2 * PI, v = y / size * 2 * PI;
      const wave = v + .105 * Math.sin(u + v * 2) + .026 * Math.sin(3 * u - v * 4);
      const pores = Math.max(0, Math.sin(wave * 79 + .85 * Math.cos(u * 4))) ** 9;
      const fibers = wood ? 1 + .17 * Math.sin(wave * 6 + 1.6 * Math.sin(v * 2)) +
        .080 * Math.sin(wave * 29) - pores * .22 : 1 + .038 * Math.sin(v * 64) * Math.cos(u * 64);
      const shade = 1 + (fibers - 1 + (Math.random() - .5) * (wood ? .04 : .105)) * contrast;
      const offset = 4 * (y * size + x);
      for (let channel = 0; channel < 3; channel++) data[offset + channel] *= shade;
    }
    c.putImageData(pixels, 0, 0);
  });
  tx.wrapS = tx.wrapT = T.RepeatWrapping;
  return tx;
}
function box(parent: T.Object3D, w: number, h: number, d: number, x: number, y: number, z: number, material: T.Material) {
  const m = new T.Mesh(reusableBox, material);
  m.scale.set(w, h, d); m.position.set(x, y, z);
  m.receiveShadow = true;
  parent.add(m);
  return m;
}
function cylinder(parent: T.Object3D, r1: number, r2: number, h: number, x: number, y: number, z: number, material: T.Material, count = 24) {
  const m = new T.Mesh(new T.CylinderGeometry(r1, r2, h, count), material);
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}
function disposeGroup(g: T.Group) {
  const seen = new Set<T.Material>();
  const geometry = new Set<T.BufferGeometry>(), textures = new Set<T.Texture>();
  g.traverse(o => {
    if (!(o instanceof T.Mesh || o instanceof T.Line)) return;
    if (o instanceof T.InstancedMesh) o.dispose();
    if (o.geometry !== reusableBox && !o.geometry.userData.retained) geometry.add(o.geometry);
    const materials = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of materials) {
      if (seen.has(m)) continue;
      seen.add(m);
      if ('map' in m && m.map instanceof T.Texture && !m.map.userData.retained) textures.add(m.map);
      m.dispose();
    }
  });
  for (const item of geometry) item.dispose();
  for (const item of textures) item.dispose();
  g.clear();
}
function makeHand() {
  const g = new T.Group(), skin = mat('#a86e50', .57), nail = mat('#c59079', .52), sleeve = mat('#171d1f');
  g.userData.finish = { skin, nail };
  function oval(x: number, y: number, z: number, a: number, b: number, d: number, material = skin) {
    const m = new T.Mesh(new T.SphereGeometry(1, 12, 10), material);
    m.scale.set(a, b, d); m.position.set(x, y, z); m.castShadow = true; g.add(m); return m;
  }
  oval(-.073, -.021, .043, .042, .022, .031).rotation.y = .15;
  oval(-.114, -.024, .048, .045, .017, .025);
  oval(-.151, -.023, .049, .029, .022, .034, sleeve);
  for (let i = 0; i < 4; i++) {
    const z = .028 + i * .016, l = [.054, .065, .057, .043][i];
    const digit = oval(-.033 + l * .21, -.026, z, l * .66, .0085, .007);
    digit.rotation.y = (i - 1) * -.18;
    oval(-.027 + l * .70, -.022, z + (i - 1) * .004, .010, .0044, .0055, nail);
  }
  oval(-.039, -.004, .003, .035, .0125, .011).rotation.z = .38;
  oval(-.012, .003, -.008, .013, .009, .008).rotation.y = -.38;
  return g;
}

export class Scene {
  renderer: T.WebGLRenderer;
  private world = new T.Scene();
  private camera = new T.PerspectiveCamera(42, 1, .025, 36);
  private readonly motion = new CameraMotion();
  private readonly followFocus = new FollowFocus();
  private readonly lookMatrix = new T.Matrix4();
  private readonly orientation = new T.Quaternion();
  private cameraSettled = true;
  private cameraView?: View;
  private projectionShift = 0;
  private pocketMarks: T.Mesh[] = [];
  private set = new T.Group();
  private room = new T.Group();
  private balls = new Map<number, { mesh: T.Mesh<T.SphereGeometry, T.MeshPhysicalMaterial>; shadow: T.Mesh<T.PlaneGeometry, T.MeshBasicMaterial> }>();
  private tableFinish?: ReturnType<typeof buildTableModel>;
  private environment: T.WebGLRenderTarget;
  private readonly audioPoint = new T.Vector3();
  private rig = new T.Group();
  private shaft = new T.Group();
  private hand = makeHand();
  private fadingCueMeshes: T.Mesh[] = [];
  private cueOpacity = 1;
  private placementRing = new T.Mesh(new T.RingGeometry(1.16, 1.53, 40), new T.MeshBasicMaterial({
    transparent: true, opacity: .97, depthWrite: false, depthTest: false, toneMapped: false,
  }));
  private kitchen = new T.Mesh(new T.PlaneGeometry(1, 1), new T.MeshBasicMaterial({
    color: '#96e5bc', transparent: true, opacity: .16, depthWrite: false,
  }));
  private sun = new T.DirectionalLight(0xfff4e4, 1.08);
  private trace = new T.Line(new T.BufferGeometry(), new T.LineDashedMaterial({
    color: 0xfff0c9, transparent: true, opacity: .7, dashSize: .035, gapSize: .020, depthWrite: false,
  }));
  private tracePoints = new Float32Array(6);
  private traceLength = new Float32Array(2);
  private rollAxis = new T.Vector3();
  private rollDelta = new T.Quaternion();
  private ghost: T.Mesh;
  private ray = new T.Raycaster();
  private w = 0;
  private h = 0;
  private ratio = 0;
  private dynamic = 1;
  private perf = 0;
  private frameCount = 0;
  private quality: Quality = 'high';
  private mobile = false;
  private finish = original;
  private cueFinish?: T.MeshStandardMaterial;
  private wallFinish?: T.MeshStandardMaterial;
  private capX = 0;
  private capZ = 0;
  private frameX = 0;
  private frameY = 0;
  private frameW = 0;
  private frameH = 0;
  private t!: Table;
  private snap = true;
  private dirty = true;
  private readonly drawnEye = new T.Vector3(Infinity, 0, 0);
  private readonly drawnOrientation = new T.Quaternion();
  private drawnCue = '';

  constructor(private holder: HTMLElement, mobileDevice = false, private safeFrame?: HTMLElement) {
    this.renderer = new T.WebGLRenderer({
      antialias: !mobileDevice, alpha: false, powerPreference: mobileDevice ? 'default' : 'high-performance',
    });
    this.renderer.toneMapping = T.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.renderer.outputColorSpace = T.SRGBColorSpace;
    this.renderer.shadowMap.type = T.PCFShadowMap;
    this.renderer.domElement.setAttribute('aria-label', 'Bàn bida 3D. Kéo để đổi hướng ngắm.');
    this.renderer.domElement.tabIndex = 0;
    this.holder.appendChild(this.renderer.domElement);
    this.world.background = new T.Color('#141b1c');
    this.world.fog = new T.Fog('#141b1c', 5.1, 11);
    this.environment = this.roomReflection(mobileDevice ? 128 : 256);
    this.world.environment = this.environment.texture;
    this.world.environmentIntensity = .55;
    this.world.add(new T.HemisphereLight(0xfff2dc, 0x655343, .84), this.sun);
    this.sun.position.set(-.74, 3.6, -.64);
    this.sun.castShadow = true;
    Object.assign(this.sun.shadow.camera, { left: -2.16, right: 2.16, top: 1.71, bottom: -1.71, near: .4, far: 7 });
    this.sun.shadow.bias = -.00028;
    this.sun.shadow.normalBias = .0025;
    this.sun.shadow.radius = 2.6;
    this.sun.shadow.mapSize.set(1024, 1024);

    this.world.add(this.set, this.room, this.rig, this.trace);
    this.trace.geometry.setAttribute('position', new T.BufferAttribute(this.tracePoints, 3));
    this.trace.geometry.setAttribute('lineDistance', new T.BufferAttribute(this.traceLength, 1));
    this.trace.frustumCulled = false;
    this.ghost = new T.Mesh(new T.RingGeometry(.024, .026, 32), new T.MeshBasicMaterial({
      color: 0xffebc4, transparent: true, opacity: .59, side: T.DoubleSide,
    }));
    this.ghost.rotation.x = -PI / 2;
    this.placementRing.rotation.x = this.kitchen.rotation.x = -PI / 2;
    this.placementRing.renderOrder = 4;
    this.world.add(this.ghost, this.placementRing, this.kitchen);
    this.rig.add(this.shaft, this.hand);
    this.hand.traverse(o => { if (o instanceof T.Mesh) this.fadingCueMeshes.push(o); });

    const cueWood = new T.MeshStandardMaterial({ map: grain('#c29862', true), roughness: .32 });
    const buttWood = new T.MeshStandardMaterial({ map: grain('#482b25', true), roughness: .36 });
    this.cueFinish = buttWood;
    const ferrule = mat('#eee2ce', .39), wrap = new T.MeshStandardMaterial({ map: grain('#252a29'), roughness: .93 });
    const blue = new T.MeshStandardMaterial({ map: grain('#457ea2'), roughness: .95 });
    const tipLeather = mat('#6c4934', .82), metal = mat('#b89550', .26, .65);
    const part = (start: number, length: number, near: number, far: number, material: T.Material) => {
      const m = cylinder(this.shaft, near, far, length, -start - length / 2, 0, 0, material, 20);
      m.rotation.z = -PI / 2; m.castShadow = true;
      this.fadingCueMeshes.push(m);
    };
    part(0, .0016, .0057, .0060, blue); part(.0016, .0041, .0060, .0065, tipLeather);
    part(.0057, .0173, .0065, .007, ferrule);
    part(.023, .704, .007, .0108, cueWood);
    part(.727, .010, .0108, .011, metal);
    part(.737, .300, .011, .014, buttWood);
    part(1.037, .288, .014, .0156, wrap);
    part(1.325, .085, .0156, .016, buttWood);
    part(1.410, .010, .016, .016, metal);
    part(1.420, .014, .016, .015, wrap);
    this.buildRoom();
  }

  private roomReflection(size: number) {
    const pmrem = new T.PMREMGenerator(this.renderer);
    const env = new RoomEnvironment();
    const fixture = new T.MeshBasicMaterial({ color: new T.Color().setRGB(3.2, 2.86, 2.45) });
    const lamps = [-.75, 0, .75].map(x => box(env, .37, .018, .34, x, 1.38, 0, fixture));
    const target = pmrem.fromScene(env, .065, .1, 100, { size });
    env.remove(...lamps);
    fixture.dispose(); env.dispose(); pmrem.dispose();
    return target;
  }

  restoreGraphics(balls: Ball[]) {
    this.world.environment = null;
    this.environment.dispose();
    this.environment = this.roomReflection(this.mobile ? 128 : 256);
    this.ratio = 0;
    this.reset(this.t, balls);
  }

  private fadeCue(target: number, dt: number) {
    const value = T.MathUtils.damp(this.cueOpacity, target, 14, dt);
    const opacity = Math.abs(value - target) < .012 ? target : value;
    if (opacity === this.cueOpacity) return;
    this.cueOpacity = opacity;
    for (const mesh of this.fadingCueMeshes) {
      const material = mesh.material as T.Material;
      mesh.castShadow = opacity >= .95;
      material.opacity = opacity;
      if (material.transparent !== (opacity < 1)) {
        material.transparent = opacity < 1;
        material.needsUpdate = true;
      }
      material.depthWrite = opacity === 1;
    }
  }

  private buildRoom() {
    const floorMap = grain('#493b33', true, .48);
    floorMap.repeat.set(5, 13);
    const floor = new T.MeshStandardMaterial({ map: floorMap, color: '#a39890', roughness: .96, envMapIntensity: .32 });
    const ground = box(this.room, 18, .09, 14, 0, -.83, 0, floor);
    ground.name = 'Lounge floor';
    ground.receiveShadow = false;
    const plaster = mat('#29352e', .92), panel = mat('#182823', .84);
    this.wallFinish = plaster;
    const trim = mat('#765947', .56, .18);
    const walnut = new T.MeshStandardMaterial({ map: grain('#654638', true), roughness: .52 });
    const upholstery = mat('#314837', .88);
    const brass = mat('#aa8655', .36, .48);
    const bulb = new T.MeshBasicMaterial({ color: '#a7855e' });
    const architecture = new T.Group();
    architecture.name = 'Perimeter architecture';
    this.room.add(architecture);
    // Keep the inner edge of all architectural details beyond the full gameplay camera envelope.
    for (const sign of [-1, 1]) {
      box(architecture, .16, 3.6, 8.9, sign * 3.62, 1, 0, plaster);
      box(architecture, .022, .70, 8.6, sign * 3.528, -.426, 0, panel);
      box(architecture, .026, .018, 8.6, sign * 3.512, -.068, 0, trim);
      box(architecture, 7.1, 3.6, .16, 0, 1, sign * 4.36, plaster);
      box(architecture, 6.8, .70, .025, 0, -.426, sign * 4.267, panel);
      box(architecture, 6.8, .018, .026, 0, -.068, sign * 4.245, trim);
      for (const z of [-2.64, 0, 2.64]) {
        box(architecture, .036, 2.02, 2.57, sign * 3.547, 1.08, z, panel);
        box(architecture, .027, .062, 1.05, sign * 3.502, 1.02, z, brass);
        box(architecture, .012, .018, .92, sign * 3.485, 1.02, z, bulb);
        for (const end of [-1, 1]) {
          box(architecture, .038, 1.97, .064, sign * 3.51, 1.08, z + end * 1.22, walnut);
        }
        box(architecture, .34, .25, 1.90, sign * 3.36, -.65, z, walnut);
        box(architecture, .36, .085, 1.90, sign * 3.36, -.49, z, upholstery);
        box(architecture, .084, .27, 1.90, sign * 3.49, -.31, z, upholstery);
      }
      for (const x of [-2.22, 0, 2.22]) {
        box(architecture, 2.16, 2.02, .036, x, 1.08, sign * 4.265, panel);
        box(architecture, 1.12, .062, .029, x, 1.02, sign * 4.237, brass);
        box(architecture, .94, .018, .012, x, 1.02, sign * 4.217, bulb);
        for (const end of [-1, 1]) {
          box(architecture, .062, 1.97, .042, x + end * 1.00, 1.08, sign * 4.222, walnut);
        }
        box(architecture, 1.92, .36, .28, x, -.60, sign * 4.09, walnut);
        box(architecture, 1.96, .025, .31, x, -.412, sign * 4.09, trim);
      }
    }
    const fixtures = new T.Group();
    fixtures.name = 'Ceiling fixture models';
    this.room.add(fixtures);
    for (const x of [-.75, 0, .75]) {
      cylinder(fixtures, .004, .004, .9, x, 1.93, 0, panel);
      cylinder(fixtures, .086, .184, .15, x, 1.46, 0, panel, 32);
      cylinder(fixtures, .174, .174, .009, x, 1.376, 0, bulb, 32);
      const lamp = new T.SpotLight(0xfff3e6, x === 0 ? 5.35 : 5.05, 2.35, .64, .68, 2);
      lamp.position.set(x, 1.36, 0);
      lamp.target.position.set(x * .84, -.02, 0);
      lamp.name = 'Table downlight';
      this.room.add(lamp, lamp.target);
    }
    fixtures.traverse(o => o.layers.set(CEILING_DECOR_LAYER));
    architecture.traverse(o => {
      o.receiveShadow = false;
      if (o instanceof T.Mesh && o.material instanceof T.MeshStandardMaterial) o.material.envMapIntensity = .42;
    });
  }

  settings(quality: Quality) {
    this.quality = quality;
    this.dirty = true;
    this.dynamic = 1;
    this.ratio = 0;
    this.renderer.shadowMap.enabled = quality === 'high' || (quality === 'medium' && !this.mobile);
    const shadowSize = quality === 'high' && !this.mobile ? 1024 : 512;
    if (this.sun.shadow.mapSize.x !== shadowSize) {
      this.sun.shadow.mapSize.setScalar(shadowSize);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
    this.applyMaterials();
  }

  mobileLayout(mobile: boolean) {
    if (this.mobile === mobile) return;
    this.mobile = mobile;
    this.settings(this.quality);
    this.snapView();
  }

  appearance(finish: Appearance) {
    this.finish = finish;
    const color = catalog.room.choices[finish.room].color;
    (this.world.background as T.Color).set(color);
    (this.world.fog as T.Fog).color.set(color);
    this.wallFinish?.color.set(finish.room ? color : '#29352e');
    this.cueFinish?.color.set(finish.cue ? catalog.cue.choices[finish.cue].color : '#ffffff');
    const { skin, nail } = this.hand.userData.finish;
    skin.color.set(catalog.glove.choices[finish.glove].color);
    nail.color.set(finish.glove ? catalog.glove.choices[finish.glove].color : '#c59079');
    this.applyMaterials();
    this.dirty = true;
  }

  private applyMaterials() {
    this.world.environment = this.environment.texture;
    if (this.tableFinish) {
      const { cloth, cushion, wood, maps } = this.tableFinish;
      const color = this.finish.cloth ? catalog.cloth.choices[this.finish.cloth].color : this.t.pockets.length ? '#207459' : '#22648b';
      cloth.color.set(color); cushion.color.set(color);
      wood.color.set(catalog.cabinet.choices[this.finish.cabinet].color);
      const high = this.quality === 'high';
      wood.clearcoat = .31;
      cloth.sheen = .13;
      for (const material of [cloth, cushion]) {
        const normal = maps.normal;
        const roughness = high ? maps.roughness : null;
        if (material.normalMap !== normal || material.roughnessMap !== roughness) {
          material.normalMap = normal; material.roughnessMap = roughness;
          material.needsUpdate = true;
        }
        material.normalScale.setScalar(.24);
      }
    }
    for (const { mesh } of this.balls.values()) {
      mesh.geometry = sphere(this.t.r, this.quality);
      const material = mesh.material;
      material.roughness = .20;
      material.clearcoat = .25;
      if (this.finish.balls === 1) { material.roughness += .12; material.clearcoat = 0; }
      if (this.finish.balls === 2) { material.roughness *= .76; material.clearcoat = .39; }
    }
  }

  pan(x: number, z: number) {
    const screen = this.audioPoint.set(x, this.t.r, z).project(this.camera);
    return T.MathUtils.clamp(screen.x * .82, -.88, .88);
  }

  reset(t: Table, balls: Ball[]) {
    const footprint = tableFootprint(t);
    this.capX = footprint.x + .024;
    this.capZ = footprint.z + .024;
    disposeGroup(this.set); this.balls.clear(); this.pocketMarks = []; this.t = t; this.snap = true;
    this.dirty = true;
    this.placementRing.scale.setScalar(t.r);
    this.kitchen.scale.set(t.x / 2, 2 * t.z, 1);
    this.kitchen.position.set(-t.x * .75, .0006, 0);
    this.tableFinish = buildTableModel(t);
    this.set.add(this.tableFinish.group);
    this.pocketMarks = this.tableFinish.markers;
    const shade = contactMap();
    const ballGeometry = sphere(t.r, this.quality);
    const contactGeometry = new T.PlaneGeometry(t.r * 2.9, t.r * 2.9);
    for (const b of balls) {
      const mesh = new T.Mesh(ballGeometry, ballMaterial(b.id, t.pockets.length > 0));
      mesh.castShadow = true;
      mesh.rotation.set(-.79 + .13 * Math.sin(b.id), -1.03 + .32 * Math.cos(b.id * 2.4), .16 * Math.sin(b.id * 1.9), 'YXZ');
      const shadow = new T.Mesh(contactGeometry, new T.MeshBasicMaterial({ map: shade, transparent: true, depthWrite: false }));
      shadow.rotation.x = -PI / 2;
      this.set.add(shadow, mesh); this.balls.set(b.id, { mesh, shadow });
    }
    this.applyMaterials();
  }

  roll(balls: Ball[], dt: number) {
    const axis = this.rollAxis;
    for (const b of balls) {
      const item = this.balls.get(b.id);
      if (!item || b.state === 'gone' || !(b.rx || b.rz || b.spin)) continue;
      axis.set(b.rz / this.t.r, b.spin, -b.rx / this.t.r);
      const magnitude = axis.length();
      if (magnitude) {
        item.mesh.quaternion.premultiply(this.rollDelta.setFromAxisAngle(axis.divideScalar(magnitude), magnitude * dt));
        this.dirty = true;
      }
    }
  }

  snapView() { this.snap = true; }

  pick(x: number, y: number, height = 0) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.ray.setFromCamera(new T.Vector2((x - rect.left) / rect.width * 2 - 1, 1 - (y - rect.top) / rect.height * 2), this.camera);
    const point = new T.Vector3();
    return this.ray.ray.intersectPlane(new T.Plane(UP, -height), point);
  }

  render(balls: Ball[], cue: Ball, shot: Shot, view: View, distance: number, height: number, dt: number,
    showCue: boolean, guide: boolean, travel: number, called: number | null, sample: CameraSample | undefined,
    placement: PlacementPreview | null, cameraDt = dt) {
    const t = this.t;
    let redraw = this.dirty;
    this.placementRing.visible = placement !== null;
    this.kitchen.visible = Boolean(placement?.kitchen);
    for (const b of balls) {
      const item = this.balls.get(b.id);
      if (!item) continue;
      const { x: oldX, y: oldY, z: oldZ } = item.mesh.position;
      if (placement && b === cue) {
        const f = this.snap ? 1 : 1 - Math.exp(-dt * 32);
        item.mesh.position.lerp(new T.Vector3(placement.x, b.y, placement.z), f);
        this.placementRing.position.set(item.mesh.position.x, .0025, item.mesh.position.z);
        this.placementRing.material.color.set(placement.valid ? '#90ffad' : '#ff5c58');
      } else item.mesh.position.set(b.x, b.y, b.z);
      const fade = b.pocket !== undefined ? T.MathUtils.smoothstep(b.y, -.133, -.07) : 1;
      const visible = b.state !== 'gone' && fade > 0;
      redraw ||= item.mesh.visible !== visible || item.mesh.material.opacity !== fade ||
        Math.abs(oldX - item.mesh.position.x) + Math.abs(oldY - item.mesh.position.y) + Math.abs(oldZ - item.mesh.position.z) > .000001;
      item.mesh.visible = visible;
      item.mesh.castShadow = b.state === 'table';
      item.mesh.material.opacity = fade;
      if (item.mesh.material.transparent !== (fade < 1)) {
        item.mesh.material.transparent = fade < 1;
        item.mesh.material.depthWrite = fade === 1;
        item.mesh.material.needsUpdate = true;
      }
      item.shadow.position.set(item.mesh.position.x, .0015, item.mesh.position.z);
      item.shadow.visible = b.state === 'table' && b.y < t.r + .15;
      const lift = Math.max(0, b.y - t.r);
      const spread = 1 + lift * 7;
      item.shadow.scale.set(spread, spread, 1);
      item.shadow.material.opacity = Math.exp(-lift * 22) * (this.quality === 'high' ? .72 : .90);
    }
    this.pocketMarks.forEach((m, i) => m.visible = i === called);
    const x = Math.cos(shot.angle), z = Math.sin(shot.angle);
    const sx = -z * shot.side * t.r * .72, sz = x * shot.side * t.r * .72;
    this.rig.visible = showCue;
    this.rig.position.set(cue.x + sx, t.r + shot.vertical * t.r * .68, cue.z + sz);
    this.rig.rotation.y = -shot.angle;
    this.shaft.rotation.z = -shot.elevation;
    const d = Math.sqrt(Math.max(.13, 1 - (shot.side * .72) ** 2 - (shot.vertical * .68) ** 2));
    this.shaft.position.set(-t.r * d - travel * Math.cos(shot.elevation), travel * Math.sin(shot.elevation), 0);
    const edge = Math.min(
      x ? (t.x + Math.sign(x) * cue.x) / Math.abs(x) : Infinity,
      z ? (t.z + Math.sign(z) * cue.z) / Math.abs(z) : Infinity,
    );
    const bridge = Math.min(.27, Math.max(.11, edge - .046));
    this.hand.position.set(-bridge, Math.max(-.010 - shot.vertical * t.r * .68,
      Math.tan(shot.elevation) * (bridge - t.r) - .012), -.040);
    const railView = view === 'aim' && showCue ? cushionProximity(t, cue) : 0;
    const previousOpacity = this.cueOpacity;
    this.fadeCue(cueOpacity(railView, shot.elevation, travel), dt);
    redraw ||= previousOpacity !== this.cueOpacity;

    this.trace.visible = this.ghost.visible = showCue && guide;
    let end = Infinity, hit = false;
    if (showCue && (guide || view === 'aim')) {
      if (x) end = Math.min(end, ((t.x - t.r) * Math.sign(x) - cue.x) / x);
      if (z) end = Math.min(end, ((t.z - t.r) * Math.sign(z) - cue.z) / z);
      for (const b of balls) {
        if (b.id === cue.id || b.state !== 'table') continue;
        const dx = b.x - cue.x, dz = b.z - cue.z;
        const along = dx * x + dz * z, offset = dx * z - dz * x;
        if (along <= 0 || Math.abs(offset) >= t.r * 2) continue;
        const d = along - Math.sqrt(4 * t.r * t.r - offset * offset);
        if (d < end) { end = d; hit = true; }
      }
      end = Math.max(.02, end);
    }
    if (this.trace.visible) {
      this.tracePoints.set([cue.x + x * .039, t.r * .94, cue.z + z * .039, cue.x + end * x, t.r * .94, cue.z + end * z]);
      this.trace.geometry.attributes.position.needsUpdate = true;
      this.traceLength[1] = Math.abs(end - .039);
      this.trace.geometry.attributes.lineDistance.needsUpdate = true;
      this.ghost.visible = hit;
      this.ghost.position.set(cue.x + end * x, .004, cue.z + end * z);
    }

    const w = this.holder.clientWidth, h = this.holder.clientHeight;
    if (!w || !h) return;
    this.perf += cameraDt;
    this.frameCount++;
    if (this.perf > 2) {
      const fps = this.frameCount / this.perf;
      this.dynamic = T.MathUtils.clamp(this.dynamic + (fps < 29 ? -.14 : fps > 49 ? .07 : 0), .62, 1);
      this.perf = this.frameCount = 0;
    }
    const cap = this.quality === 'low' ? .92 : this.quality === 'medium' ? 1.30 : 1.75;
    const ratio = Math.min(devicePixelRatio, cap, this.mobile ? (this.quality === 'high' ? 1.5 : 1.24) : Infinity) * this.dynamic;
    const resized = w !== this.w || h !== this.h;
    const frameW = this.safeFrame?.offsetWidth || w;
    const frameH = this.safeFrame?.offsetHeight || h;
    const frameX = this.safeFrame?.offsetLeft ?? 0, frameY = this.safeFrame?.offsetTop ?? 0;
    const reframed = resized || frameW !== this.frameW || frameH !== this.frameH ||
      frameX !== this.frameX || frameY !== this.frameY;
    if (resized || Math.abs(ratio - this.ratio) > .04) {
      redraw = true;
      this.w = w; this.h = h; this.ratio = ratio;
      this.renderer.setPixelRatio(ratio);
      this.renderer.setSize(w, h, false);
    }
    const snap = this.snap || (Boolean(this.safeFrame) && reframed);
    const changedView = view !== this.cameraView;
    const horizontal = view === 'aim' ? 0 : (w - frameW) / 2 - frameX;
    const projectionShift = snap ? horizontal : T.MathUtils.damp(this.projectionShift, horizontal, 10, cameraDt);
    if (reframed || Math.abs(projectionShift - this.projectionShift) > .01) {
      redraw = true;
      this.projectionShift = projectionShift;
      this.frameW = frameW; this.frameH = frameH; this.frameX = frameX; this.frameY = frameY;
      if (this.safeFrame) {
        // Shift the projection centre, while rendering into the entire canvas.
        this.camera.setViewOffset(w, h, projectionShift, (h - frameH) / 2 - frameY, w, h);
      } else {
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
      }
    }
    const roomLimit = Math.min(
      x ? (3.12 + Math.sign(x) * cue.x) / Math.abs(x) : Infinity,
      z ? (3.8 + Math.sign(z) * cue.z) / Math.abs(z) : Infinity,
    );
    const aimDistance = Math.min(distance + .12 * Math.max(0, 1 - w / h), roomLimit);
    const behind = aimPoint(cue, x, z, -aimDistance);
    const dest = new T.Vector3(behind.x, t.r + height + railView * .31, behind.z);
    const focus = hit ? T.MathUtils.clamp(end * .46, .21, .80) : .64;
    const along = T.MathUtils.lerp(.84, focus, railView);
    const at = new T.Vector3(cue.x + x * along, .054, cue.z + z * along);
    const verticalFov = Math.tan(this.camera.fov * PI / 360);
    const framed = this.mobile || Boolean(this.safeFrame);
    const portrait = framed && w < h;
    const frameZoom = 1 + Math.max(0, distance - 1.44) * .23;
    const safeHorizontal = verticalFov * frameW / h, safeVertical = verticalFov * frameH / h;
    if (view === 'top') {
      const fit = framed
        ? .06 + frameZoom * Math.max((portrait ? this.capZ : this.capX) / safeHorizontal, (portrait ? this.capX : this.capZ) / safeVertical)
        : Math.max((t.x + .28) / this.camera.aspect, t.z + .25) / verticalFov * (.70 + .21 * distance);
      dest.set(0, fit, .0001);
      at.set(0, 0, 0);
    } else if (view === 'follow') {
      if (changedView) this.followFocus.reset(cue);
      this.followFocus.update(cue, balls, cameraDt, sample);
      const { center, spread } = this.followFocus;
      at.set(center.x * .29, .035, center.z * .29);
      const widen = 1 + .16 * spread;
      dest.set(-.73, 2.36, 1.05).multiplyScalar(widen).add(at);
    }

    const back = dest.clone().sub(at).normalize();
    const up = framed && view !== 'aim' ? new T.Vector3(portrait ? 1 : 0, 0, portrait ? 0 : -1) : UP;
    if (view === 'follow') {
      // Fit the destination before smoothing so the frustum never pushes the live camera abruptly.
      const right = up.clone().cross(back).normalize();
      const vertical = back.clone().cross(right);
      const p = new T.Vector3();
      let extra = 0;
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) for (const y of [0, .06]) {
        p.set(sx * this.capX, y, sz * this.capZ).sub(dest);
        extra = Math.max(extra, p.dot(back) + Math.max(
          Math.abs(p.dot(right)) / safeHorizontal, Math.abs(p.dot(vertical)) / safeVertical) * frameZoom);
      }
      dest.addScaledVector(back, extra);
    }

    if (changedView) this.cameraSettled = false;
    this.cameraView = view;
    this.snap = false;
    this.orientation.setFromRotationMatrix(this.lookMatrix.lookAt(dest, at, up));
    if (snap) {
      this.motion.reset();
      this.camera.position.copy(dest);
      this.camera.quaternion.copy(this.orientation);
      this.cameraSettled = true;
    } else if (view === 'aim' && this.cameraSettled) {
      // Live aiming responds immediately on-axis once the cinematic transition has settled.
      this.camera.position.lerp(dest, 1 - Math.exp(-cameraDt * 9));
      const depth = (cue.x - this.camera.position.x) * x + (cue.z - this.camera.position.z) * z;
      const aligned = aimPoint(cue, x, z, -T.MathUtils.clamp(depth, .56, roomLimit));
      this.camera.position.x = aligned.x;
      this.camera.position.z = aligned.z;
      this.camera.quaternion.setFromRotationMatrix(this.lookMatrix.lookAt(this.camera.position, at, up));
    } else {
      this.cameraSettled = this.motion.update(this.camera.position, this.camera.quaternion, dest, this.orientation, cameraDt);
      if (this.cameraSettled) this.motion.reset();
    }
    const cueKey = [view, shot.angle, shot.side, shot.vertical, shot.elevation, showCue, guide, travel, called,
      placement?.valid, placement?.kitchen].join('|');
    if (!redraw && cueKey === this.drawnCue && this.drawnEye.distanceToSquared(this.camera.position) < 1e-8 &&
      Math.abs(this.drawnOrientation.dot(this.camera.quaternion)) > 1 - 1e-9) return;
    this.dirty = false;
    this.drawnCue = cueKey;
    this.drawnEye.copy(this.camera.position);
    this.drawnOrientation.copy(this.camera.quaternion);
    this.renderer.render(this.world, this.camera);
  }
}
