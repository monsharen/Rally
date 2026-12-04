import { BufferAttribute, BufferGeometry, Color, DoubleSide, Group, Mesh, MeshBasicMaterial, MirroredRepeatWrapping, RepeatWrapping, SRGBColorSpace, TextureLoader } from 'three';
import { makeRng, valueNoise } from '../core/rng';
import { Biome, biomeFrom, biomeValue } from './biome';
import type { Terrain } from './terrain';
import type { Track } from './track';

/**
 * Photographic forest behind the first rows of 3D plants.
 *
 * Each strip is a real panorama unrolled into a flat "elevation" of forest at true scale
 * (tools/build_photo_assets.py), pre-cut into tree-sized slices. Two things are built from them:
 *
 *  - Slice cards: every slice stands on its own card at its own distance from the road, scaled
 *    to stay true-size there, and turned to face oncoming traffic. Looking down the road you see
 *    them face-on (a flat wall would smear edge-on), and they slide past each other with real
 *    parallax and occlusion as you drive.
 *  - A continuous back wall further out, so there is never a gap to see through.
 *
 * The sky in each photo is keyed out in the shader, leaving real canopy silhouettes against our
 * own sky. Cost: one draw call per strip for the whole stage.
 */

interface StripInfo {
  file: string;
  /** Wall height in metres. */
  height: number;
  /** Metres of wall one copy of the strip covers. */
  length: number;
  /** Metres of the strip that sit below the photo's eye line. */
  eye: number;
  /** Distance in metres at which the strip's content is true-size. */
  dist: number;
  /** Tile by mirroring (strip is a partial panorama) rather than wrapping (full 360). */
  mirror: boolean;
  /** [u0, u1, nearness 0..1] per slice. */
  slices: [number, number, number][];
  /** Sky-key thresholds on the darkest colour channel (linear). */
  key: [number, number];
}

/** Slice cards per biome: which strips, and the band of lateral distances they stand in. */
const CARDS: { biome: Biome; strips: string[]; near: number; far: number }[] = [
  { biome: Biome.Deciduous, strips: ['decid_a', 'decid_b', 'decid_c'], near: 5.2, far: 10.5 },
  { biome: Biome.Pine, strips: ['pine_a', 'pine_b'], near: 7.5, far: 21 },
];
/** Continuous back walls: lateral offset from the centreline, size multiplier, strips. */
const LAYERS: { biome: Biome; lateral: number; scale: number; strips: string[] }[] = [
  { biome: Biome.Deciduous, lateral: 13.5, scale: 1.7, strips: ['decid_c', 'decid_a'] },
  { biome: Biome.Pine, lateral: 26, scale: 1.4, strips: ['pine_b', 'pine_a'] },
  { biome: Biome.Open, lateral: 46, scale: 1.1, strips: ['pine_b', 'pine_a'] },
];
/** Closest a card may come to the centreline. */
const CLEARANCE = 4.6;
const STEP = 2; // metres of road per wall quad
const EYE_HEIGHT = 1.6;

export async function createPhotoWalls(track: Track, terrain: Terrain, seed: number, anisotropy: number, exclude: (x: number, z: number) => boolean = () => false): Promise<Group> {
  const base = `${import.meta.env.BASE_URL}photo/`;
  const info: Record<string, StripInfo> = await (await fetch(`${base}walls.json`)).json();
  const group = new Group();
  const batches = new Map<string, { pos: number[]; uv: number[]; local: number[]; idx: number[] }>();
  const batch = (name: string) => {
    let b = batches.get(name);
    if (!b) batches.set(name, (b = { pos: [], uv: [], local: [], idx: [] }));
    return b;
  };
  const rng = makeRng(seed * 13 + 3);
  const biomeAt = (i: number) => biomeFrom(biomeValue(track.x[i], track.z[i], seed));

  // --- Slice cards.
  for (const set of CARDS) {
    for (const side of [-1, 1]) {
      let s = 0; // metres along the road
      let cursor = Math.floor(rng() * 1000);
      while (s < track.n - 1) {
        const i = Math.floor(s);
        if (biomeAt(i) !== set.biome) {
          s += 2;
          continue;
        }
        // Walk through a strip's slices in order (back and forth for mirrored strips), so
        // neighbouring cards are neighbouring bits of the same real forest.
        const name = set.strips[Math.floor(valueNoise(s / 110, side * 5.7, seed + 60) * 2.999) % set.strips.length];
        const info_ = info[name];
        const count = info_.slices.length;
        const lap = Math.floor(cursor / count);
        const back = info_.mirror && lap % 2 === 1;
        const [u0, u1, nearness] = info_.slices[back ? count - 1 - (cursor % count) : cursor % count];
        cursor++;

        let lateral = set.far + (set.near - set.far) * nearness + (rng() - 0.5) * 1.2;
        const scale = Math.min(1.7, Math.max(0.75, lateral / info_.dist));
        const width = (u1 - u0) * info_.length * scale * 1.12; // slight overlap with neighbours
        const theta = (38 + rng() * 26) * (Math.PI / 180); // angle between card and road
        lateral = Math.max(lateral, CLEARANCE + (width / 2) * Math.sin(theta));
        const ox = -track.tz[i] * side;
        const oz = track.tx[i] * side;
        const cx = track.x[i] + ox * lateral;
        const cz = track.z[i] + oz * lateral;
        // Along the card: forwards and in towards the road, so its face looks back at the driver.
        const wx = track.tx[i] * Math.cos(theta) - ox * Math.sin(theta);
        const wz = track.tz[i] * Math.cos(theta) - oz * Math.sin(theta);
        const ax = cx - (wx * width) / 2;
        const az = cz - (wz * width) / 2;
        const bx = cx + (wx * width) / 2;
        const bz = cz + (wz * width) / 2;
        if (terrain.roadDistAt(bx, bz) > CLEARANCE - 0.3 && terrain.roadDistAt(cx, cz) > CLEARANCE && !exclude(cx, cz)) {
          const y = terrain.heightAt(cx, cz) + EYE_HEIGHT - info_.eye * scale;
          const h = info_.height * scale;
          const flip = back !== (side < 0);
          const ua = flip ? u1 : u0;
          const ub = flip ? u0 : u1;
          const b = batch(name);
          const v = b.pos.length / 3;
          b.pos.push(ax, y, az, bx, y, bz, bx, y + h, bz, ax, y + h, az);
          b.uv.push(ua, 0, ub, 0, ub, 1, ua, 1);
          b.local.push(0, 1, 1, 0);
          b.idx.push(v, v + 1, v + 2, v, v + 2, v + 3);
        }
        s += Math.max(1.5, width * Math.cos(theta) * 0.62);
      }
    }
  }

  // --- Continuous back walls.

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
        const here = biomeAt(i) === layer.biome;
        const pick = Math.floor(valueNoise(k / 90, li * 7.3 + side * 3.1, seed + 40) * 2.999);
        const strip = here && !exclude(x, z) && terrain.roadDistAt(x, z) > layer.lateral * 0.6 ? layer.strips[pick % layer.strips.length] : null;
        if (prev) dist += Math.hypot(x - prev.x, z - prev.z);
        if (prev && strip && prev.strip === strip) {
          const s = info[strip];
          const b = batch(strip);
          const h = s.height * layer.scale;
          const drop = s.eye * layer.scale - EYE_HEIGHT;
          const len = s.length * layer.scale;
          const prevDist = dist - Math.hypot(x - prev.x, z - prev.z);
          const u0 = (prevDist / len) * side + li * 0.37;
          const u1 = (dist / len) * side + li * 0.37;
          const v = b.pos.length / 3;
          b.pos.push(prev.x, prev.y - drop, prev.z, x, y - drop, z, x, y - drop + h, z, prev.x, prev.y - drop + h, prev.z);
          b.uv.push(u0, 0, u1, 0, u1, 1, u0, 1);
          b.local.push(0.5, 0.5, 0.5, 0.5);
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
      material.defines = { KEY_LO: s.key[0].toFixed(3), KEY_HI: s.key[1].toFixed(3) };
      material.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nattribute float aLocal;\nvarying float vLocal;\nvarying vec3 vView;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLocal = aLocal;')
          .replace('#include <project_vertex>', '#include <project_vertex>\nvView = mvPosition.xyz;');
        shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vLocal;\nvarying vec3 vView;').replace(
          '#include <alphatest_fragment>',
          /* glsl */ `
          // Key out the photo's sky and mist: bright and colourless. Fade the top edge out as well.
          vec3 px = sampledDiffuseColor.rgb;
          float hi = max(px.r, max(px.g, px.b));
          float lo = min(px.r, min(px.g, px.b));
          float sky = smoothstep(KEY_LO, KEY_HI, lo) * (1.0 - smoothstep(0.18, 0.42, (hi - lo) / max(hi, 1e-3)));
          diffuseColor.a = (1.0 - sky) * smoothstep(1.0, 0.8, vMapUv.y + lo * 0.25);
          // Slice cards: ragged fade at the cut edges, eaten away fastest where the photo is brightest.
          float edge = min(vLocal, 1.0 - vLocal);
          diffuseColor.a *= smoothstep(0.0, 0.1, edge - lo * 0.12);
          // Back walls (vLocal fixed at 0.5) vanish when seen edge-on, where a flat photo would smear;
          // the cards in front face the viewer there and cover the gap.
          vec3 fn = normalize(cross(dFdx(vView), dFdy(vView)));
          float facing = abs(dot(fn, normalize(vView)));
          diffuseColor.a *= mix(1.0, smoothstep(0.18, 0.36, facing), step(0.499, edge));
          #include <alphatest_fragment>`,
        );
      };
      const geo = new BufferGeometry();
      geo.setAttribute('position', new BufferAttribute(new Float32Array(b.pos), 3));
      geo.setAttribute('uv', new BufferAttribute(new Float32Array(b.uv), 2));
      geo.setAttribute('aLocal', new BufferAttribute(new Float32Array(b.local), 1));
      geo.setIndex(new BufferAttribute(new Uint32Array(b.idx), 1));
      const mesh = new Mesh(geo, material);
      mesh.frustumCulled = false;
      group.add(mesh);
    }),
  );
  return group;
}
