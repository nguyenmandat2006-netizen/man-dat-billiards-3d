import * as T from 'three';
import { ballColor, stripeCream } from './ball-colors.ts';

const maps = new Map<string, T.CanvasTexture>();

function map(key: string, width: number, height: number, draw: (c: CanvasRenderingContext2D) => void, data = false) {
  const hit = maps.get(key);
  if (hit) return hit;
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  draw(canvas.getContext('2d')!);
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = data ? T.NoColorSpace : T.SRGBColorSpace;
  texture.wrapS = texture.wrapT = T.RepeatWrapping;
  texture.anisotropy = 4;
  texture.userData.retained = true;
  maps.set(key, texture);
  return texture;
}

function noise(w: number, h: number, seed: number) {
  const grid = Float32Array.from({ length: w * h }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    return (seed >>> 0) / 4294967296;
  });
  return (u: number, v: number) => {
    const x = u * w, y = v * h;
    const ix = Math.floor(x), iy = Math.floor(y);
    const a = x - ix, b = y - iy;
    const ax = a * a * (3 - 2 * a), by = b * b * (3 - 2 * b);
    const i = ((ix % w) + w) % w, j = ((iy % h) + h) % h;
    const nextI = (i + 1) % w, nextJ = (j + 1) % h;
    const row = T.MathUtils.lerp(grid[j * w + i], grid[j * w + nextI], ax);
    return T.MathUtils.lerp(row, T.MathUtils.lerp(grid[nextJ * w + i], grid[nextJ * w + nextI], ax), by);
  };
}

export function railWood(pool: boolean) {
  return map(pool ? 'smoked-rosewood' : 'dark-walnut', 512, 256, c => {
    const out = c.createImageData(512, 256);
    const ripple = noise(5, 9, 10), fibers = noise(8, 49, 62), pores = noise(101, 190, 93);
    const pigment = noise(5, 31, 71);
    const rgb = pool ? [78, 47, 35] : [49, 38, 32];
    for (let y = 0; y < 256; y++) for (let x = 0; x < 512; x++) {
      const u = x / 512, v = y / 256;
      const growth = v + (ripple(u, v) - .5) * .049;
      const ring = pigment(u, growth);
      const figure = .87 + .23 * ring + (fibers(u, growth) - .5) * .14 -
        .085 * Math.max(0, Math.sin(growth * 25 * Math.PI * 2)) ** 12 * pores(u, v);
      const at = (x + y * 512) * 4;
      for (let channel = 0; channel < 3; channel++) out.data[at + channel] = rgb[channel] * figure;
      out.data[at + 3] = 255;
    }
    c.putImageData(out, 0, 0);
  });
}

export function leatherMap() {
  return map('leather', 128, 128, c => {
    const out = c.createImageData(128, 128);
    const hide = noise(16, 16, 157), pore = noise(56, 56, 112);
    for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
      const u = x / 128, v = y / 128, i = (y * 128 + x) * 4;
      const g = 22 + 12 * hide(u, v) + 6 * pore(u, v);
      out.data.set([g * 1.07, g, g * .91, 255], i);
    }
    c.putImageData(out, 0, 0);
  });
}

export function feltMaps() {
  const f = noise(54, 42, 33);
  const fn = (x: number, y: number) => {
    const warp = Math.cos(x * Math.PI / 4) * (.54 + .46 * Math.cos((y + 2 * x) * Math.PI / 8) ** 2);
    const weft = Math.cos(y * Math.PI / 4) * (.52 + .48 * Math.sin((x + 2 * y) * Math.PI / 8) ** 2);
    return .23 * (warp + weft) + .38 * f(x / 128, y / 128);
  };
  const render = (key: string, data: boolean, sample: (x: number, y: number) => number[]) => map(key, 128, 128, c => {
    const out = c.createImageData(128, 128);
    for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) out.data.set(sample(x, y), (y * 128 + x) * 4);
    c.putImageData(out, 0, 0);
  }, data);
  const albedo = render('felt-colour', false, (x, y) => {
    const g = 234 + fn(x, y) * 9;
    return [g, g, g, 255];
  });
  const normal = render('felt-normal', true, (x, y) => [
    128 + (fn(x - 1, y) - fn(x + 1, y)) * 36,
    128 + (fn(x, y - 1) - fn(x, y + 1)) * 36, 255, 255,
  ]);
  const roughness = render('felt-roughness', true, (x, y) => [255, 231 + fn(x, y) * 24, 255, 255]);
  return { albedo, normal, roughness };
}

export function ballTexture(id: number, pool: boolean) {
  return map((pool ? 'pool-' : 'carom-') + id, 768, 384, c => {
    c.scale(1.5, 1.5);
    const stripe = pool && id >= 9;
    const color = ballColor(id, pool);
    c.fillStyle = stripe ? stripeCream : color;
    c.fillRect(0, 0, 512, 256);
    if (stripe) {
      c.fillStyle = color;
      c.fillRect(0, 256 / 3, 512, 256 / 3);
    }
    if (pool && id > 0) for (const x of [128, 384]) {
      c.fillStyle = '#faf5ea';
      c.beginPath(); c.arc(x, 128, 31, 0, 2 * Math.PI); c.fill();
      c.fillStyle = '#151719';
      c.font = 'bold 38px Arial'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(String(id), x, 128.6);
      if (id === 6 || id === 9) c.fillRect(x - 8, 145, 16, 1.8);
    }
    if (!pool && id !== 1) for (const [x, y] of [[58, 128], [185, 71], [255, 145], [348, 74], [438, 145], [220, 206]]) {
      c.fillStyle = '#a5232c';
      c.beginPath(); c.arc(x, y, 5, 0, 2 * Math.PI); c.fill();
    }
  });
}

export function contactMap() {
  return map('contact-shadow', 64, 64, c => {
    const g = c.createRadialGradient(32, 32, 2, 32, 32, 31);
    g.addColorStop(0, 'rgba(0,0,0,.76)');
    g.addColorStop(.29, 'rgba(0,0,0,.61)');
    g.addColorStop(.56, 'rgba(0,0,0,.26)');
    g.addColorStop(.78, 'rgba(0,0,0,.055)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = g; c.fillRect(0, 0, 64, 64);
  });
}

export function tableShadowMap() {
  return map('floor-penumbra', 128, 96, c => {
    const image = c.createImageData(128, 96);
    for (let y = 0; y < 96; y++) for (let x = 0; x < 128; x++) {
      const dx = (x - 63.5) / 63.5, dz = (y - 47.5) / 47.5;
      const d = Math.pow(dx ** 4 + dz ** 4, .25);
      image.data[(y * 128 + x) * 4 + 3] = Math.round(106 * (1 - T.MathUtils.smoothstep(d, .26, .98)));
    }
    c.putImageData(image, 0, 0);
  });
}

export function ballMaterial(id: number, pool: boolean) {
  return new T.MeshPhysicalMaterial({
    map: ballTexture(id, pool), ior: 1.57, metalness: 0, roughness: .18,
    clearcoat: .28, clearcoatRoughness: .24, specularIntensity: .66,
  });
}
