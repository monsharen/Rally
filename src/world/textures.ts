import { DataTexture, LinearMipmapLinearFilter, RepeatWrapping, RGBAFormat, SRGBColorSpace, TextureLoader, UnsignedByteType, type Texture } from 'three';
import { makeRng } from '../core/rng';

/**
 * Ground uses photo-scanned PBR sets from public/textures (see the README there).
 * Foliage cards use cut-outs from real forest panoramas (public/photo, built by tools/build_photo_assets.py).
 * Swap these for photo-sourced atlases later without touching the geometry code.
 */

export const ATLAS_TILES = { leafA: 0, leafB: 1, pine: 2, grass: 3 } as const;

/** UV rect [u0, v0, u1, v1] of a tile in the 2x2 foliage atlas (inset to avoid mip bleeding). */
export function tileUV(tile: number): [number, number, number, number] {
  const col = tile % 2;
  const row = Math.floor(tile / 2);
  const m = 0.004;
  return [col * 0.5 + m, 0.5 - row * 0.5 + m, col * 0.5 + 0.5 - m, 1 - row * 0.5 - m];
}

export async function loadFoliageAtlas(): Promise<Texture> {
  const tex = await new TextureLoader().loadAsync(`${import.meta.env.BASE_URL}photo/foliage.webp`);
  tex.colorSpace = SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export async function loadBarkTexture(): Promise<Texture> {
  const tex = await new TextureLoader().loadAsync(`${import.meta.env.BASE_URL}textures/bark_diff.jpg`);
  tex.colorSpace = SRGBColorSpace;
  tex.wrapS = tex.wrapT = RepeatWrapping;
  tex.anisotropy = 4;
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
