import { BufferAttribute, BufferGeometry, Group, Mesh, MeshStandardMaterial } from 'three';
import type { GroundTextures } from './textures';
import { Biome, biomeFrom, biomeValue } from './biome';
import { smooth, type Terrain } from './terrain';

/**
 * Terrain render mesh, split into chunks so three.js can frustum-cull it.
 * The road isn't separate geometry: the shader layers photo-scanned gravel, rut mud, puddles
 * and verge from a per-vertex distance-to-centreline, so physics and visuals can never disagree.
 */
export function createTerrainMesh(terrain: Terrain, tex: GroundTextures, seed: number): Group {
  const group = new Group();
  const chunkCells = 64;
  const cn = chunkCells + 1;
  const { n1, step, size, h, roadDist } = terrain;
  const half = size / 2;

  const index = new Uint16Array(chunkCells * chunkCells * 6);
  let k = 0;
  for (let z = 0; z < chunkCells; z++) {
    for (let x = 0; x < chunkCells; x++) {
      const a = z * cn + x;
      index.set([a, a + cn, a + 1, a + 1, a + cn, a + cn + 1], k);
      k += 6;
    }
  }
  const indexAttr = new BufferAttribute(index, 1);

  const material = new MeshStandardMaterial({ roughness: 1, metalness: 0 });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, {
      uNoise: { value: tex.noise },
      uGravelD: { value: tex.gravel.diff }, uGravelN: { value: tex.gravel.nor }, uGravelA: { value: tex.gravel.arm },
      uMudD: { value: tex.mud.diff }, uMudN: { value: tex.mud.nor }, uMudA: { value: tex.mud.arm },
      uForestD: { value: tex.forest.diff }, uForestN: { value: tex.forest.nor },
    });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aGround;\nvarying vec3 vGround;\nvarying vec2 vXZ;\nvarying vec3 vGeoN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGround = aGround;\nvXZ = position.xz;\nvGeoN = normal;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
        uniform sampler2D uNoise, uGravelD, uGravelN, uGravelA, uMudD, uMudN, uMudA, uForestD, uForestN;
        varying vec3 vGround;
        varying vec2 vXZ;
        varying vec3 vGeoN;
        float gRough;
        vec2 gNormal;`,
      )
      .replace(
        '#include <map_fragment>',
        /* glsl */ `
        float d = vGround.x;            // metres from road centreline
        float canopy = vGround.y;       // 0 open sky .. 1 under closed canopy
        float grassy = vGround.z;       // 0 leaf litter .. 1 grass
        vec4 nMid = texture2D(uNoise, vXZ * 0.061);
        vec4 nWide = texture2D(uNoise, vXZ * 0.0113);

        // Photo-scanned layers, world-projected at their real-world tile sizes.
        vec2 uvG = vXZ / 3.0;
        vec2 uvM = mat2(0.94, 0.34, -0.34, 0.94) * vXZ / 1.3;
        vec2 uvF = vXZ / 2.35;
        vec3 gCol = texture2D(uGravelD, uvG).rgb;
        // A second, larger, rotated sample breaks up visible tiling down the road.
        gCol = mix(gCol, texture2D(uGravelD, mat2(0.8, -0.6, 0.6, 0.8) * uvG * 0.23).rgb, 0.3);
        vec3 gArm = texture2D(uGravelA, uvG).rgb;
        vec2 gNor = texture2D(uGravelN, uvG).xy * 2.0 - 1.0;
        vec3 mCol = texture2D(uMudD, uvM).rgb;
        vec3 mArm = texture2D(uMudA, uvM).rgb;
        vec2 mNor = texture2D(uMudN, uvM).xy * 2.0 - 1.0;
        vec3 fCol = texture2D(uForestD, uvF).rgb;
        vec2 fNor = texture2D(uForestN, uvF).xy * 2.0 - 1.0;

        // Wheel ruts: churned wet mud, filling the crevices between stones first (AO as a height proxy).
        float rut = smoothstep(0.6, 0.12, abs(d - 0.8 + (nWide.r - 0.5) * 0.5));
        float mudW = smoothstep(0.3, 0.7, rut * (0.5 + 0.7 * nMid.b) + (0.6 - gArm.r) * 0.6);
        vec3 road = mix(gCol * gArm.r, mCol * mArm.r, mudW);
        float rough = mix(gArm.g * 0.85, mArm.g * 0.55, mudW);   // everything is damp today
        vec2 nor = mix(gNor, mNor * 1.3, mudW);
        road *= 0.82 + 0.36 * nWide.b;

        // Standing water where the ruts are deepest: dark, mirror-flat, reflects the sky.
        float puddle = rut * smoothstep(0.55, 0.63, nMid.r * 0.6 + nWide.g * 0.4);
        road = mix(road, road * 0.3, puddle);
        rough = mix(rough, 0.03, puddle);
        nor *= 1.0 - puddle;

        // Verge and forest floor.
        float lum = dot(fCol, vec3(0.4, 0.5, 0.1));
        vec3 grass = mix(vec3(0.045, 0.075, 0.02), vec3(0.12, 0.16, 0.05), nMid.a) * (0.5 + 4.0 * lum);
        vec3 ground = mix(fCol, grass, 0.55 * clamp(grassy + (nMid.r - 0.5) * 0.6, 0.0, 1.0));

        float edge = smoothstep(1.7, 2.7, d + (nMid.g - 0.5) * 1.1 + (0.5 - gArm.r) * 0.5);
        vec3 col = mix(road, ground, edge);
        gRough = mix(rough, 0.95, edge);
        gNormal = mix(nor, fNor, edge);
        col *= 1.0 - canopy * (0.2 + 0.4 * smoothstep(2.0, 8.0, d));
        diffuseColor.rgb = col;
        `,
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = gRough;')
      .replace(
        '#include <normal_fragment_maps>',
        // Tangent frame is just world X/Z: the ground is close to flat and the textures are world-projected.
        'normal = normalize(mat3(viewMatrix) * normalize(vGeoN + vec3(gNormal.x, 0.0, gNormal.y)));',
      );
  };

  for (let cz = 0; cz < terrain.cells / chunkCells; cz++) {
    for (let cx = 0; cx < terrain.cells / chunkCells; cx++) {
      const pos = new Float32Array(cn * cn * 3);
      const nor = new Float32Array(cn * cn * 3);
      const ground = new Float32Array(cn * cn * 3);
      let v = 0;
      for (let z = 0; z < cn; z++) {
        for (let x = 0; x < cn; x++) {
          const gx = cx * chunkCells + x;
          const gz = cz * chunkCells + z;
          const gi = gz * n1 + gx;
          const wx = gx * step - half;
          const wz = gz * step - half;
          pos[v] = wx;
          pos[v + 1] = h[gi];
          pos[v + 2] = wz;
          const hl = h[gz * n1 + Math.max(0, gx - 1)];
          const hr = h[gz * n1 + Math.min(n1 - 1, gx + 1)];
          const hd = h[Math.max(0, gz - 1) * n1 + gx];
          const hu = h[Math.min(n1 - 1, gz + 1) * n1 + gx];
          const nx = hl - hr;
          const nz = hd - hu;
          const ny = 2 * step;
          const l = Math.hypot(nx, ny, nz);
          nor[v] = nx / l;
          nor[v + 1] = ny / l;
          nor[v + 2] = nz / l;
          const bv = biomeValue(wx, wz, seed);
          const b = biomeFrom(bv);
          ground[v] = roadDist[gi];
          ground[v + 1] = b === Biome.Deciduous ? 1 : b === Biome.Pine ? 0.55 : 0.05;
          ground[v + 2] = smooth(0.4, 0.52, bv);
          v += 3;
        }
      }
      const geo = new BufferGeometry();
      geo.setAttribute('position', new BufferAttribute(pos, 3));
      geo.setAttribute('normal', new BufferAttribute(nor, 3));
      geo.setAttribute('aGround', new BufferAttribute(ground, 3));
      geo.setIndex(indexAttr);
      geo.computeBoundingSphere();
      group.add(new Mesh(geo, material));
    }
  }
  return group;
}
