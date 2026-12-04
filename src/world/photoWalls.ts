import { BufferAttribute, BufferGeometry, Color, DoubleSide, Group, Mesh, MeshBasicMaterial, MirroredRepeatWrapping, RepeatWrapping, SRGBColorSpace, TextureLoader } from 'three';
import { valueNoise } from '../core/rng';
import { Biome, biomeFrom, biomeValue } from './biome';
import type { Terrain } from './terrain';
import type { Track } from './track';

/**
 * Photographic forest behind the first rows of 3D plants.
 *
 * Each strip is a real panorama unrolled into a flat "elevation" of forest at true scale
 * (tools/build_photo_assets.py). Strips are hung on vertical ribbons that follow the road at two
 * depths per side, so near and far photo layers slide against each other as you drive. The sky in
 * each photo is keyed out in the shader, which leaves real canopy silhouettes against our own sky
 * and lets the far layer show through gaps in the near one.
 *
 * Cost: one draw call and a few hundred quads per strip for the whole stage.
 */

interface StripInfo {
  file: string;
  /** Wall height in metres. */
  height: number;
  /** Metres of wall one copy of the strip covers. */
  length: number;
  /** Metres of the strip that sit below the photo's eye line. */
  eye: number;
  /** Tile by mirroring (strip is a partial panorama) rather than wrapping (full 360). */
  mirror: boolean;
}

/** Ribbons per biome: lateral offset from the centreline, size multiplier, and the strips hung there. */
const LAYERS: { biome: Biome; lateral: number; scale: number; strips: string[] }[] = [
  { biome: Biome.Deciduous, lateral: 5.6, scale: 1, strips: ['decid_a', 'decid_b', 'decid_c'] },
  { biome: Biome.Deciduous, lateral: 11, scale: 1.5, strips: ['decid_c', 'decid_a'] },
  { biome: Biome.Pine, lateral: 9, scale: 0.8, strips: ['pine_a', 'pine_b'] },
  { biome: Biome.Pine, lateral: 19, scale: 1.15, strips: ['pine_b', 'pine_a'] },
  { biome: Biome.Open, lateral: 46, scale: 1.1, strips: ['pine_b', 'pine_a'] },
];
const STEP = 2; // metres of road per wall quad
const EYE_HEIGHT = 1.6;

export async function createPhotoWalls(track: Track, terrain: Terrain, seed: number, anisotropy: number): Promise<Group> {
  const base = `${import.meta.env.BASE_URL}photo/`;
  const info: Record<string, StripInfo> = await (await fetch(`${base}walls.json`)).json();
  const group = new Group();
  const batches = new Map<string, { pos: number[]; uv: number[]; idx: number[] }>();

  LAYERS.forEach((layer, li) => {
    for (const side of [-1, 1]) {
      let dist = 0;
      let prev: { x: number; y: number; z: number; strip: string | null } | null = null;
      for (let k = 0; k <= track.n; k += STEP) {
        const i = k % track.n;
        const x = track.x[i] - track.tz[i] * side * layer.lateral;
        const z = track.z[i] + track.tx[i] * side * layer.lateral;
        const y = terrain.heightAt(x, z);
        // Keep one strip for a stretch of road, then switch for variety.
        const here = biomeFrom(biomeValue(track.x[i], track.z[i], seed)) === layer.biome;
        const pick = Math.floor(valueNoise(k / 90, li * 7.3 + side * 3.1, seed + 40) * 2.999);
        const strip = here && terrain.roadDistAt(x, z) > layer.lateral * 0.6 ? layer.strips[pick % layer.strips.length] : null;
        if (prev) dist += Math.hypot(x - prev.x, z - prev.z);
        if (prev && strip && prev.strip === strip) {
          const s = info[strip];
          let b = batches.get(strip);
          if (!b) batches.set(strip, (b = { pos: [], uv: [], idx: [] }));
          const h = s.height * layer.scale;
          const drop = s.eye * layer.scale - EYE_HEIGHT;
          const len = s.length * layer.scale;
          const prevDist = dist - Math.hypot(x - prev.x, z - prev.z);
          const u0 = (prevDist / len) * side + li * 0.37;
          const u1 = (dist / len) * side + li * 0.37;
          const v = b.pos.length / 3;
          b.pos.push(prev.x, prev.y - drop, prev.z, x, y - drop, z, x, y - drop + h, z, prev.x, prev.y - drop + h, prev.z);
          b.uv.push(u0, 0, u1, 0, u1, 1, u0, 1);
          b.idx.push(v, v + 1, v + 2, v, v + 2, v + 3);
        }
        prev = { x, y, z, strip };
      }
    }
  });

  const loader = new TextureLoader();
  await Promise.all(
    [...batches.entries()].map(async ([name, b]) => {
      const s = info[name];
      const map = await loader.loadAsync(base + s.file);
      map.colorSpace = SRGBColorSpace;
      map.wrapS = s.mirror ? MirroredRepeatWrapping : RepeatWrapping;
      map.anisotropy = anisotropy;
      // The photos are already lit; the tint only matches their exposure to the rendered scene.
      const material = new MeshBasicMaterial({ map, color: new Color().setScalar(1.25), alphaTest: 0.5, side: DoubleSide });
      material.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <alphatest_fragment>',
          /* glsl */ `
          // Key out the photo's sky and mist: bright and colourless. Fade the top edge out as well.
          vec3 px = sampledDiffuseColor.rgb;
          float hi = max(px.r, max(px.g, px.b));
          float lo = min(px.r, min(px.g, px.b));
          float sky = smoothstep(0.30, 0.52, lo) * (1.0 - smoothstep(0.18, 0.42, (hi - lo) / max(hi, 1e-3)));
          diffuseColor.a = (1.0 - sky) * smoothstep(1.0, 0.94, vMapUv.y);
          #include <alphatest_fragment>`,
        );
      };
      const geo = new BufferGeometry();
      geo.setAttribute('position', new BufferAttribute(new Float32Array(b.pos), 3));
      geo.setAttribute('uv', new BufferAttribute(new Float32Array(b.uv), 2));
      geo.setIndex(new BufferAttribute(new Uint32Array(b.idx), 1));
      const mesh = new Mesh(geo, material);
      mesh.frustumCulled = false;
      group.add(mesh);
    }),
  );
  return group;
}
