import * as T from 'three';
import type { Pocket, Table } from './physics.ts';
import { POOL, pocketThroat } from './physics.ts';
import { contactMap, feltMaps, leatherMap, railWood, tableShadowMap } from './table-textures.ts';

type Point = { x: number; z: number };
type Rail = { a: Point; b: Point; kind: 'rail' | 'jaw' | 'back' };
const pocketSegments = 64;

export function railBoundary(t: Table): Rail[] {
  if (!t.pockets.length) {
    const points = [
      { x: -t.x, z: -t.z }, { x: t.x, z: -t.z },
      { x: t.x, z: t.z }, { x: -t.x, z: t.z },
    ];
    return points.map((a, i) => ({ a, b: points[(i + 1) % points.length], kind: 'rail' }));
  }
  const ordered = t.pockets.slice().sort((a, b) => Math.atan2(a.z, a.x) - Math.atan2(b.z, b.x));
  return ordered.flatMap((p, i) => [
    ...p.walls.map(({ a, b, jaw }): Rail => ({ a, b, kind: jaw ? 'jaw' : 'back' })),
    { a: p.walls[p.walls.length - 1].b, b: ordered[(i + 1) % ordered.length].walls[0].a, kind: 'rail' as const },
  ]);
}

function rounded(x: number, z: number, r: number) {
  return new T.Shape().moveTo(-x + r, -z).lineTo(x - r, -z).quadraticCurveTo(x, -z, x, -z + r)
    .lineTo(x, z - r).quadraticCurveTo(x, z, x - r, z)
    .lineTo(-x + r, z).quadraticCurveTo(-x, z, -x, z - r)
    .lineTo(-x, -z + r).quadraticCurveTo(-x, -z, -x + r, -z);
}

function cutout(points: Point[]) {
  const [start, ...rest] = points;
  const path = new T.Path().moveTo(start.x, -start.z);
  for (const p of rest) path.lineTo(p.x, -p.z);
  return path.closePath();
}

function frame(x: number, z: number, curve: number, opening?: T.Path) {
  const shape = rounded(x, z, curve);
  if (opening) shape.holes.push(opening);
  return shape;
}

function mapExtrusion(geometry: T.ExtrudeGeometry, side: boolean) {
  const positions = geometry.getAttribute('position'), uv = geometry.getAttribute('uv');
  for (const { start, count, materialIndex } of geometry.groups) {
    for (let i = start; i < start + count; i++) {
      if (materialIndex === 0) {
        const x = positions.getX(i), y = positions.getY(i);
        uv.setXY(i, x * (side ? 1.18 : .75), y * 4.8);
      } else uv.setXY(i, uv.getX(i) * .82, uv.getY(i) * 4.2);
    }
  }
}

function moulding(parent: T.Object3D, shape: T.Shape, material: T.Material, bottom: number, top: number, bevel: number) {
  const geometry = new T.ExtrudeGeometry(shape, {
    depth: top - bottom - 2 * bevel, bevelEnabled: bevel > 0,
    bevelSegments: 3, bevelSize: bevel, bevelThickness: bevel, curveSegments: 9,
  });
  mapExtrusion(geometry, bottom < -.28);
  const mesh = new T.Mesh(geometry, material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = bottom + bevel;
  mesh.receiveShadow = mesh.castShadow = true;
  parent.add(mesh);
  return mesh;
}

type Profile = { y: number; x: number; z: number; radius: number; shift?: number };

function cabinetSkin(parent: T.Object3D, levels: Profile[], material: T.Material, name: string) {
  const coords: number[] = [], uv: number[] = [], indices: number[] = [];
  let stride = 0;
  levels.forEach(({ y, x, z, radius, shift = 0 }, row) => {
    const edge = rounded(x, z, radius).getPoints(6);
    stride = edge.length;
    let length = 0;
    edge.forEach((point, col) => {
      if (col) length += point.distanceTo(edge[col - 1]);
      coords.push(point.x + shift, y, point.y);
      uv.push(length, y * 4.2);
      if (row && col) {
        const i = row * stride + col;
        indices.push(i - stride - 1, i, i - 1, i - stride - 1, i - stride, i);
      }
    });
  });
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute(coords, 3));
  geometry.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const normals = geometry.getAttribute('normal');
  for (let row = 0; row < levels.length; row++) {
    const a = row * stride, b = a + stride - 1;
    const normal = new T.Vector3().fromBufferAttribute(normals, a)
      .add(new T.Vector3().fromBufferAttribute(normals, b)).normalize();
    normals.setXYZ(a, normal.x, normal.y, normal.z);
    normals.setXYZ(b, normal.x, normal.y, normal.z);
  }
  const mesh = new T.Mesh(geometry, material);
  mesh.name = name;
  mesh.castShadow = mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function outward({ a, b }: Rail) {
  const dx = b.x - a.x, dz = b.z - a.z, length = Math.hypot(dx, dz);
  return { x: dz / length, z: -dx / length };
}

function offsetAt(n0: Point, n1: Point, position: Point, amount: number) {
  const scale = amount / Math.max(.65, 1 + n0.x * n1.x + n0.z * n1.z);
  return { x: position.x + (n0.x + n1.x) * scale, z: position.z + (n0.z + n1.z) * scale };
}

function railMesh(boundary: Rail[], cushion: T.Material, liner: T.Material, pool: boolean) {
  const nose = pool ? POOL.cushionNose : .0355;
  const profile = [[.006, .004], [.0015, .027], [0, nose], [.004, .040],
    [.020, .0465], [.048, .053], [.072, .050], [.074, .014]];
  const coords: number[] = [], uvs: number[] = [], indices: number[] = [];
  const geometry = new T.BufferGeometry();
  const normals = boundary.map(outward);
  let length = 0;
  for (let i = 0; i <= boundary.length; i++) {
    const index = i % boundary.length;
    const now = boundary[index], previous = (index + boundary.length - 1) % boundary.length;
    const before = boundary[previous];
    const backing = [now.kind, before.kind].includes('back');
    const facing = [now.kind, before.kind].includes('jaw');
    const width = backing ? .47 : facing ? .81 : 1;
    const guard = [[0, -.018], [0, .020], [0, nose], [0, .044],
      [.002, .049], [.007, .052], [.014, .054], [.017, .049]];
    for (const [d, h] of backing ? guard : profile) {
      const p = offsetAt(normals[previous], normals[index], now.a, backing ? d : d * width);
      coords.push(p.x, h + (pool ? 0 : .0012), p.z);
      uvs.push(length * 28, (d + h * .68) * 28);
    }
    if (i === boundary.length) break;
    length += Math.hypot(now.b.x - now.a.x, now.b.z - now.a.z);
    const base = i * profile.length;
    const start = indices.length;
    for (let j = 0; j < profile.length - 1; j++) {
      const a = base + j, b = a + profile.length;
      indices.push(a, b, b + 1, a, b + 1, a + 1);
    }
    const material = now.kind === 'back' ? 1 : 0;
    const last = geometry.groups.at(-1);
    if (last?.materialIndex === material) last.count += indices.length - start;
    else geometry.addGroup(start, indices.length - start, material);
  }
  geometry.setAttribute('position', new T.Float32BufferAttribute(coords, 3));
  geometry.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const mesh = new T.Mesh(geometry, [cushion, liner]);
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.name = 'Cushion noses and pocket facings';
  return mesh;
}

function poolCap(parent: T.Object3D, boundary: Rail[], inner: Point[], outer: T.Shape, wood: T.Material, metal: T.Material) {
  const edge = outer.getPoints(20);
  const rays = [...inner];
  // The outer edge progresses around the cabinet even where the inner edge turns back at a jaw.
  boundary.forEach(({ kind }, start) => {
    const n = boundary.length;
    if (kind !== 'jaw' || boundary[(start + n - 1) % n].kind !== 'rail') return;
    let span = 1;
    while (boundary[(start + span) % n].kind !== 'rail') span++;
    const end = (start + span) % n;
    const a0 = inner[start], b0 = inner[end];
    const previous = outward(boundary[(start + n - 1) % n]), next = outward(boundary[end]);
    const a = { x: a0.x + previous.z * .075, z: a0.z - previous.x * .075 };
    const b = { x: b0.x - next.z * .075, z: b0.z + next.x * .075 };
    for (let k = 0; k <= span; k++) rays[(start + k) % n] =
      { x: T.MathUtils.lerp(a.x, b.x, k / span), z: T.MathUtils.lerp(a.z, b.z, k / span) };
  });
  const centerRay = (p: Point) => {
    for (let i = 1; i < edge.length; i++) {
      const a = edge[i - 1], b = edge[i], dx = b.x - a.x, dz = b.y - a.y;
      const cross = p.x * dz - p.z * dx;
      if (Math.abs(cross) < 1e-7) continue;
      const span = (a.x * p.z - a.y * p.x) / cross;
      const distance = (a.x * dz - a.y * dx) / cross;
      if (span >= -1e-7 && span <= 1 + 1e-7 && distance > 0) return { x: p.x * distance, z: p.z * distance };
    }
    return p;
  };
  const coords: number[] = [], uv: number[] = [], indices: number[] = [];
  const geometry = new T.BufferGeometry();
  const joins: { inner: Point; outer: Point }[][] = [];
  for (const [i, rail] of boundary.entries()) {
    const a = inner[i], b = inner[(i + 1) % inner.length];
    const ra = rays[i], rb = rays[(i + 1) % rays.length];
    const angle = Math.atan2(ra.x * rb.z - ra.z * rb.x, ra.x * rb.x + ra.z * rb.z);
    const steps = Math.max(1, Math.ceil(angle / .018));
    const start = indices.length;
    const run: { inner: Point; outer: Point }[] = [];
    joins.push(run);
    for (let k = 0; k <= steps; k++) {
      const p = { x: T.MathUtils.lerp(a.x, b.x, k / steps), z: T.MathUtils.lerp(a.z, b.z, k / steps) };
      const q = centerRay({ x: T.MathUtils.lerp(ra.x, rb.x, k / steps), z: T.MathUtils.lerp(ra.z, rb.z, k / steps) });
      const base = coords.length / 3;
      const inset = .005 / Math.hypot(q.x, q.z);
      run.push({ inner: p, outer: { x: q.x * (1 - inset), z: q.z * (1 - inset) } });
      for (const [point, height, inset] of [[p, .054, 0], [q, .054, .005], [q, .050, 0], [q, .009, 0]] as const) {
        const length = Math.hypot(point.x, point.z);
        coords.push(point.x * (1 - inset / length), height, point.z * (1 - inset / length));
        uv.push(point.x * .75, point.z * 4.8 + (height - .054) * 4);
      }
      if (k) for (let j = 1; j < 3; j++) {
        const v = base + j;
        indices.push(v - 4, v, v + 1, v - 4, v + 1, v - 3);
      }
    }
    geometry.addGroup(start, indices.length - start, rail.kind === 'rail' ? 0 : 1);
  }
  const n = boundary.length;
  const isWood = (i: number) => boundary[i % n].kind === 'rail';
  for (let i = 0; i < n; i++) {
    if (isWood(i) === isWood(i + n - 1)) continue;
    const run = [...joins[i]];
    for (let j = i + 1; j < i + n && isWood(j) === isWood(i); j++) run.push(...joins[j % n].slice(1));
    const points = [...run.map(({ inner }) => inner), ...run.reverse().map(({ outer }) => outer)];
    const faces = T.ShapeUtils.triangulateShape(points.map(p => new T.Vector2(p.x, -p.z)), []);
    const base = coords.length / 3, start = indices.length;
    for (const p of points) {
      coords.push(p.x, .054, p.z); uv.push(p.x * .75, p.z * 4.8);
    }
    for (const [a, b, c] of faces) indices.push(base + a, base + b, base + c);
    geometry.addGroup(start, indices.length - start, isWood(i) ? 0 : 1);
  }
  geometry.setAttribute('position', new T.Float32BufferAttribute(coords, 3));
  geometry.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const cap = new T.Mesh(geometry, [wood, metal]);
  cap.name = 'Wood rails with inset satin pocket castings';
  cap.receiveShadow = cap.castShadow = true;
  parent.add(cap);
}

function pocketOutline(p: Pocket) {
  const facing = new T.Vector2(p.side ? 0 : Math.sign(p.x), Math.sign(p.z)).normalize();
  return Array.from({ length: pocketSegments }, (_, i) => {
    const theta = i / pocketSegments * Math.PI * 2;
    const x = Math.cos(theta), z = Math.sin(theta), along = x * facing.x + z * facing.y;
    const rear = T.MathUtils.smoothstep(along, -.19, .73);
    const rim = pocketThroat(p, x, z);
    return { x, z, rear, rim };
  });
}

function pocketBag(parent: T.Object3D, p: Pocket, liner: T.MeshStandardMaterial, outline: ReturnType<typeof pocketOutline>) {
  const coords: number[] = [], uv: number[] = [], colors: number[] = [], indices: number[] = [];
  for (let i = 0; i <= pocketSegments; i++) {
    const { x, z, rear, rim } = outline[i % pocketSegments];
    // Continue the throat vertically into the bag. The guard is the upper back wall.
    const section = [
      [0, -POOL.bagDepth, .025], [rim * .72, .007 - POOL.bagDepth, .04], [rim * .94, .035 - POOL.bagDepth, .055],
      [rim + .003, -.123, .09], [rim + .003, -.053, .20],
      [rim + .001, -.025, .43], [rim, -rear * .017, .63], [rim - .0015, .002 - rear * .018, .67],
    ];
    section.forEach(([distance, y, shade], j) => {
      coords.push(p.x + x * distance, y, p.z + z * distance);
      uv.push(i / pocketSegments * 7, (y + distance) * 14);
      colors.push(shade, shade, shade);
      if (i && j) {
        const a = i * section.length + j, b = a - section.length;
        indices.push(b - 1, a - 1, a, b - 1, a, b);
      }
    });
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.Float32BufferAttribute(coords, 3));
  geometry.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  geometry.setAttribute('color', new T.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const well = new T.Mesh(geometry, liner);
  well.name = p.side ? 'Recessed side pocket' : 'Recessed corner pocket';
  well.receiveShadow = true;
  parent.add(well);
}

function addDiamonds(parent: T.Object3D, t: Table, pool: boolean, ivory: T.Material, bezel: T.Material) {
  const shape = new T.Shape().moveTo(0, .0081).lineTo(.0071, 0).lineTo(0, -.0081).lineTo(-.0071, 0).closePath();
  const geometry = new T.ShapeGeometry(shape);
  const trim = new T.ShapeGeometry(shape).scale(1.28, 1.28, 1);
  const spots: Point[] = [];
  for (const side of [-1, 1]) {
    for (const n of [-3, -2, -1, 0, 1, 2, 3]) {
      if (pool && n === 0) continue;
      spots.push({ x: n * t.x / 4, z: side * (t.z + .113) });
    }
    for (const n of [-1, 0, 1]) spots.push({ x: side * (t.x + .109), z: n * t.z / 2 });
  }
  const stones = new T.InstancedMesh(geometry, ivory, spots.length);
  const rims = new T.InstancedMesh(trim, bezel, spots.length);
  const pose = new T.Object3D();
  pose.rotation.x = -Math.PI / 2;
  spots.forEach(({ x, z }, i) => {
    pose.position.set(x, .0546, z); pose.updateMatrix(); rims.setMatrixAt(i, pose.matrix);
    pose.position.y = .0552; pose.updateMatrix(); stones.setMatrixAt(i, pose.matrix);
  });
  stones.receiveShadow = rims.receiveShadow = true;
  parent.add(rims, stones);
}

export function buildTableModel(t: Table) {
  const pool = t.pockets.length > 0;
  const group = new T.Group();
  group.name = pool ? 'Nine-foot pool cabinet' : 'Pocketless carom cabinet';
  const clothColor = pool ? '#288069' : '#22648b';
  const maps = feltMaps();
  const cloth = new T.MeshPhysicalMaterial({
    color: clothColor, map: maps.albedo, roughness: .96,
    sheenColor: pool ? '#558b79' : '#4e7a9d', sheenRoughness: .94, specularIntensity: .13,
  });
  const cushion = new T.MeshStandardMaterial({ color: clothColor, map: maps.albedo, roughness: .91 });
  const wood = new T.MeshPhysicalMaterial({
    map: railWood(pool), roughness: .44, clearcoatRoughness: .30, metalness: 0, specularIntensity: .68,
  });
  const leather = new T.MeshStandardMaterial({ map: leatherMap(), roughness: .79 });
  const cavity = new T.MeshStandardMaterial({
    map: leather.map, roughness: .89, side: T.DoubleSide, vertexColors: true,
  });
  const dark = new T.MeshStandardMaterial({ color: '#241e1d', roughness: .54 });
  const piping = new T.MeshStandardMaterial({
    color: pool ? '#816859' : '#797572', metalness: .44, roughness: .44,
  });
  const ivory = new T.MeshPhysicalMaterial({ color: '#f3e7ce', roughness: .36, clearcoat: .21 });

  const boundary = railBoundary(t), normals = boundary.map(outward);
  const capEdge = boundary.map((rail, i) => {
    const prev = (i + boundary.length - 1) % boundary.length;
    const adjacent = boundary[prev].kind;
    const widening = rail.kind === 'back' || adjacent === 'back' ? .014 :
      rail.kind === 'jaw' || adjacent === 'jaw' ? .042 : .066;
    return offsetAt(normals[prev], normals[i], rail.a, widening);
  });
  const { x: outerX, z: outerZ } = tableFootprint(t);
  const corner = pool ? .112 : .056;
  if (pool) {
    const metal = new T.MeshPhysicalMaterial({ color: '#8b8178', metalness: .80, roughness: .44,
      anisotropy: .54, anisotropyRotation: Math.PI / 2 });
    poolCap(group, boundary, capEdge, rounded(outerX - .004, outerZ - .004, corner), wood, metal);
  } else {
    moulding(group, frame(outerX - .004, outerZ - .004, corner, cutout(capEdge)), wood, .009, .054, .004);
  }
  const edge = (y: number, taper: number): Profile =>
    ({ x: outerX - taper, z: outerZ - taper, radius: Math.max(.034, corner - taper * .53), y });
  cabinetSkin(group, [edge(.018, .006), edge(.006, 0), edge(-.041, 0), edge(-.100, .006),
    edge(-.170, .025), edge(-.184, .043)], wood, 'Sculpted rosewood apron');
  cabinetSkin(group, [edge(-.173, .026), edge(-.178, .029)], piping, 'Satin lower inlay');
  cabinetSkin(group, [edge(-.178, .030), edge(-.185, .046), edge(-.213, .069), edge(-.230, .092)],
    dark, 'Recessed graphite chassis');

  // The cloth cutout and the molded leather meet on the same set of rim vertices.
  const bedShape = rounded(t.x + (pool ? .147 : .069), t.z + (pool ? .147 : .069), pool ? .045 : .038);
  const outlines = t.pockets.map(pocketOutline);
  t.pockets.forEach((p, i) => bedShape.holes.push(cutout(outlines[i]
    .map(({ x, z, rim }) => ({ x: p.x + x * rim, z: p.z + z * rim })))));
  const plane = new T.ShapeGeometry(bedShape, 32);
  const uv = plane.getAttribute('uv');
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 32, uv.getY(i) * 32);
  const bed = new T.Mesh(plane, cloth);
  bed.rotation.x = -Math.PI / 2;
  bed.receiveShadow = true;
  group.add(bed, railMesh(boundary, cushion, leather, pool));

  if (t.libre) {
    const points: number[] = [];
    for (const x of [-1, 1]) for (const z of [-1, 1]) {
      points.push((t.x - .71) * x, .001, t.z * z, t.x * x, .001, (t.z - .355) * z);
    }
    const lines = new T.BufferGeometry().setAttribute('position', new T.Float32BufferAttribute(points, 3));
    group.add(new T.LineSegments(lines, new T.LineBasicMaterial({ color: '#adc0cd', transparent: true, opacity: .45 })));
  }

  const penumbra = (w: number, d: number, x: number, z: number, map: T.Texture, opacity: number, y: number) => {
    const shadow = new T.Mesh(new T.PlaneGeometry(w, d),
      new T.MeshBasicMaterial({ map, opacity, transparent: true, depthWrite: false }));
    shadow.name = 'Soft cabinet contact shadow';
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.set(x, y, z);
    group.add(shadow);
  };
  penumbra(2 * outerX + .62, 2 * outerZ + .69, .11, .06, tableShadowMap(), .82, -.775);
  const footMap = contactMap();
  for (const side of [-1, 1]) for (const z of pool ? [0] : [-t.z * .58, t.z * .58]) {
    const x = side * t.x * .61;
    const width = pool ? .176 : .126, depth = pool ? t.z * .67 : .139;
    const leg = cabinetSkin(group, [
      { x: width + .026, z: depth + .030, y: -.215, radius: .052 },
      { x: width + .019, z: depth + .016, y: -.267, radius: .050 },
      { x: width - .017, z: depth - .034, y: -.489, radius: .046, shift: side * .038 },
      { x: width - .026, z: depth - .041, y: -.700, radius: .043, shift: side * .071 },
      { x: width - .033, z: depth - .045, y: -.753, radius: .041, shift: side * .080 },
    ], wood, 'Splayed pedestal');
    leg.position.set(x, 0, z);
    const footX = x + side * .080;
    const foot = moulding(group, rounded(width - .026, depth - .040, .046), dark, -.787, -.743, .009);
    foot.position.x = footX; foot.position.z = z;
    penumbra((width + .15) * 2, (depth + .20) * 2, footX, z, footMap, .53, -.774);
  }

  addDiamonds(group, t, pool, ivory, dark);
  const markers = [];
  for (const [i, p] of t.pockets.entries()) {
    pocketBag(group, p, cavity, outlines[i]);
    const mark = new T.Mesh(new T.RingGeometry(p.radius + .005, p.radius + .012, 48),
      new T.MeshBasicMaterial({ color: '#edbf72', depthWrite: false }));
    mark.rotation.x = -Math.PI / 2; mark.position.set(p.x, .011, p.z); mark.visible = false;
    markers.push(mark); group.add(mark);
  }
  return { group, cloth, cushion, wood, maps, markers };
}

export function tableFootprint(t: Table) {
  return { x: t.x + (t.pockets.length ? .173 : .151), z: t.z + (t.pockets.length ? .165 : .151) };
}
