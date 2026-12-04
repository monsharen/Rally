import { CanvasTexture, DataTexture, LinearMipmapLinearFilter, RepeatWrapping, RGBAFormat, SRGBColorSpace, TextureLoader, UnsignedByteType, type Texture } from 'three';
import { makeRng } from '../core/rng';

/**
 * Ground uses photo-scanned PBR sets from public/textures (see the README there).
 * Foliage and noise textures are generated procedurally at load.
 * Swap these for photo-sourced atlases later without touching the geometry code.
 */

export const ATLAS_TILES = { leafA: 0, leafB: 1, pine: 2, grass: 3 } as const;

/** UV rect [u0, v0, u1, v1] of a tile in the 2x2 foliage atlas (inset to avoid mip bleeding). */
export function tileUV(tile: number): [number, number, number, number] {
  const col = tile % 2;
  const row = Math.floor(tile / 2);
  const m = 0.012;
  return [col * 0.5 + m, 0.5 - row * 0.5 + m, col * 0.5 + 0.5 - m, 1 - row * 0.5 - m];
}

export function createFoliageAtlas(): CanvasTexture {
  const S = 512;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = S * 2;
  const g = canvas.getContext('2d')!;
  const rng = makeRng(1234);

  const leafCluster = (ox: number, oy: number, hue: number, light: number) => {
    g.save();
    g.translate(ox + S / 2, oy + S / 2);
    // A few twigs so the cluster reads as a branch rather than confetti.
    g.strokeStyle = 'rgba(38,30,20,0.9)';
    for (let i = 0; i < 7; i++) {
      const a = rng() * Math.PI * 2;
      g.lineWidth = 2 + rng() * 2.5;
      g.beginPath();
      g.moveTo(0, 0);
      g.quadraticCurveTo(Math.cos(a) * 90, Math.sin(a) * 90, Math.cos(a + 0.4) * 215, Math.sin(a + 0.4) * 215);
      g.stroke();
    }
    const count = 520;
    for (let i = 0; i < count; i++) {
      const depth = i / count; // back (dark) to front (light)
      const a = rng() * Math.PI * 2;
      const r = Math.pow(rng(), 0.55) * S * 0.46;
      const len = 26 + rng() * 30;
      g.save();
      g.translate(Math.cos(a) * r, Math.sin(a) * r);
      g.rotate(rng() * Math.PI * 2);
      const l = light * (0.42 + depth * 0.75) + (rng() - 0.5) * 6;
      g.fillStyle = `hsl(${hue + (rng() - 0.5) * 30}, ${26 + rng() * 20}%, ${l}%)`;
      g.beginPath();
      g.moveTo(-len / 2, 0);
      g.quadraticCurveTo(0, -len * 0.42, len / 2, 0);
      g.quadraticCurveTo(0, len * 0.42, -len / 2, 0);
      g.fill();
      g.strokeStyle = `hsla(${hue}, 40%, ${l + 9}%, 0.6)`;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(-len / 2, 0);
      g.lineTo(len / 2, 0);
      g.stroke();
      g.restore();
    }
    g.restore();
  };

  const pineBough = (ox: number, oy: number) => {
    g.save();
    g.translate(ox + S / 2, oy + S / 2);
    for (let b = 0; b < 22; b++) {
      const a = rng() * Math.PI * 2;
      const len = S * (0.24 + rng() * 0.2);
      g.save();
      g.rotate(a);
      g.strokeStyle = 'rgb(46,34,22)';
      g.lineWidth = 3.5;
      g.beginPath();
      g.moveTo(0, 0);
      g.lineTo(len, 0);
      g.stroke();
      for (let k = 0; k < 260; k++) {
        const t = 0.12 + rng() * 0.88;
        const nl = 12 + rng() * 15;
        const side = rng() < 0.5 ? -1 : 1;
        g.strokeStyle = `hsl(${105 + rng() * 35}, ${30 + rng() * 22}%, ${11 + rng() * 17}%)`;
        g.lineWidth = 2.4;
        g.beginPath();
        g.moveTo(t * len, 0);
        g.lineTo(t * len + nl * 0.55, side * nl * (0.4 + rng() * 0.6));
        g.stroke();
      }
      g.restore();
    }
    g.restore();
  };

  const grassTuft = (ox: number, oy: number) => {
    for (let i = 0; i < 150; i++) {
      const depth = i / 150;
      const bx = ox + S * (0.14 + rng() * 0.72);
      const lean = (rng() - 0.5) * S * 0.42;
      const h = S * (0.3 + rng() * 0.66);
      g.strokeStyle = `hsl(${66 + rng() * 42}, ${28 + rng() * 22}%, ${11 + depth * 17 + rng() * 8}%)`;
      g.lineWidth = 3 + rng() * 5;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(bx, oy + S);
      g.quadraticCurveTo(bx + lean * 0.2, oy + S - h * 0.6, bx + lean, oy + S - h);
      g.stroke();
    }
  };

  leafCluster(0, 0, 108, 24);
  leafCluster(S, 0, 88, 31);
  pineBough(0, S);
  grassTuft(S, S);

  const tex = new CanvasTexture(canvas);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  tex.minFilter = LinearMipmapLinearFilter;
  return tex;
}

/** Tileable multi-octave noise in RGBA (independent channels), used as ground detail. */
export function createNoiseTexture(size = 256): DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let ch = 0; ch < 4; ch++) {
    const acc = new Float32Array(size * size);
    let amp = 1;
    let norm = 0;
    for (let period = 8; period <= size / 2; period *= 2) {
      const rng = makeRng(ch * 97 + period);
      const lat = new Float32Array(period * period);
      for (let i = 0; i < lat.length; i++) lat[i] = rng();
      for (let y = 0; y < size; y++) {
        const fy = (y / size) * period;
        const iy = Math.floor(fy);
        const ty = fy - iy;
        const vy = ty * ty * (3 - 2 * ty);
        for (let x = 0; x < size; x++) {
          const fx = (x / size) * period;
          const ix = Math.floor(fx);
          const tx = fx - ix;
          const vx = tx * tx * (3 - 2 * tx);
          const x1 = (ix + 1) % period;
          const y1 = (iy + 1) % period;
          const a = lat[iy * period + ix];
          const b = lat[iy * period + x1];
          const c = lat[y1 * period + ix];
          const d = lat[y1 * period + x1];
          acc[y * size + x] += amp * (a + (b - a) * vx + (c - a) * vy + (a - b - c + d) * vx * vy);
        }
      }
      norm += amp;
      amp *= 0.62;
    }
    for (let i = 0; i < acc.length; i++) data[i * 4 + ch] = Math.round((acc[i] / norm) * 255);
  }
  const tex = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  tex.wrapS = tex.wrapT = RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

export interface GroundTextures {
  noise: Texture;
  gravel: { diff: Texture; nor: Texture; arm: Texture };
  mud: { diff: Texture; nor: Texture; arm: Texture };
  forest: { diff: Texture; nor: Texture };
}

export async function loadGroundTextures(anisotropy: number): Promise<GroundTextures> {
  const loader = new TextureLoader();
  const load = async (name: string, srgb: boolean) => {
    const t = await loader.loadAsync(`${import.meta.env.BASE_URL}textures/${name}.jpg`);
    t.wrapS = t.wrapT = RepeatWrapping;
    t.anisotropy = anisotropy;
    if (srgb) t.colorSpace = SRGBColorSpace;
    return t;
  };
  const [gd, gn, ga, md, mn, ma, fd, fn] = await Promise.all([
    load('gravel_diff', true), load('gravel_nor', false), load('gravel_arm', false),
    load('mud_diff', true), load('mud_nor', false), load('mud_arm', false),
    load('forest_diff', true), load('forest_nor', false),
  ]);
  return {
    noise: createNoiseTexture(),
    gravel: { diff: gd, nor: gn, arm: ga },
    mud: { diff: md, nor: mn, arm: ma },
    forest: { diff: fd, nor: fn },
  };
}
