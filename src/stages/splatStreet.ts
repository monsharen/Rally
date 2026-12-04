import RAPIER from '@dimforge/rapier3d-compat';
import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import { Color } from 'three';
import { PHYSICS_DT } from '../world/physicsWorld';
import { HeightGrid } from '../world/heightGrid';
import { yawFromDirection, type Stage, type StageOptions } from './stage';

/**
 * A captured Gaussian-splat scene you can drive through.
 *
 * Scenery is the splat scan itself (several .sog chunks at one level of detail). There is no
 * render mesh at all: the physics ground, the route and its guard rails come from ground.bin /
 * ground.json, which tools/build_splat_stage.py derives from the same splats - the scanned floor
 * is drivable, and smooth invisible rails follow whatever stands on it (walls, bollards, boats).
 */

const SCENES: Record<string, { dir: string; lods: Record<string, string[]>; desktop: string; touch: string; env: string; credit: string }> = {
  muggia: {
    dir: 'splats/muggia/',
    lods: { '4': ['4_0', '4_1', '4_2', '4_3'], '5': ['5_0', '5_1'] },
    desktop: '4',
    touch: '5',
    env: 'env',
    credit: 'Scan: “Alleys of historical Muggia, Italy” by Paolo Tosolini (CC BY 4.0), via SuperSplat',
  },
  hvar: {
    dir: 'splats/hvar/',
    lods: { '2': ['2_0', '2_1', '2_2', '2_3'], '3': ['3_0', '3_1'] },
    desktop: '2',
    touch: '3',
    env: 'env',
    credit: 'Scan: “Port of Hvar, Croatia” by Paolo Tosolini (CC BY 4.0), via SuperSplat',
  },
};

interface GroundInfo {
  cell: number;
  nx: number;
  nz: number;
  originX: number;
  originZ: number;
  /** Factor the scene is enlarged by, relative to the scan. */
  scale: number;
  length: number;
  /** Route centreline, x / y / z, about a metre apart. */
  route: [number, number, number][];
  /** Guard rails down the right and left of the route, x / y / z. */
  rails: [number, number, number][][];
}

/**
 * Invisible walls along both sides of the route, plus a cap behind the start and beyond the finish.
 * They follow the scanned walls but are smooth, so the car glances off instead of snagging.
 */
export function addRails(world: RAPIER.World, rails: [number, number, number][][], route: [number, number, number][]): void {
  const segment = (a: [number, number, number], b: [number, number, number]) => {
    const dx = b[0] - a[0];
    const dz = b[2] - a[2];
    const len = Math.hypot(dx, dz);
    if (len < 0.05) return;
    const yaw = Math.atan2(-dz, dx); // turns the box's long (x) axis onto the segment
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(len / 2 + 0.12, 2.5, 0.15)
        .setTranslation((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + 2, (a[2] + b[2]) / 2)
        .setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) })
        .setFriction(0.05)
        .setRestitution(0.1),
    );
  };
  for (const rail of rails) for (let i = 1; i < rail.length; i++) segment(rail[i - 1], rail[i]);
  if (rails.length === 2 && rails[0].length && rails[1].length) {
    // Close both ends a little way past the first and last route points.
    const cap = (end: number, from: number) => {
      const [x, y, z] = route[end];
      const dx = x - route[from][0];
      const dz = z - route[from][2];
      const l = Math.hypot(dx, dz) || 1;
      const ox = (dx / l) * 5;
      const oz = (dz / l) * 5;
      const p = (r: [number, number, number]): [number, number, number] => [r[0] + ox, y, r[2] + oz];
      const a = rails[0][end === 0 ? 0 : rails[0].length - 1];
      const b = rails[1][end === 0 ? 0 : rails[1].length - 1];
      segment(a, p(a));
      segment(b, p(b));
      segment(p(a), p(b));
    };
    cap(0, 4);
    cap(route.length - 1, route.length - 5);
  }
}

export async function createSplatStreetStage(name: string, opts: StageOptions): Promise<Stage> {
  const sceneDef = SCENES[name];
  const base = import.meta.env.BASE_URL + sceneDef.dir;
  const info: GroundInfo = await (await fetch(`${base}ground.json`)).json();
  const raw = new Int16Array(await (await fetch(`${base}ground.bin`)).arrayBuffer());
  const grid = new HeightGrid(info.nx, info.nz, info.cell, info.originX, info.originZ, Float32Array.from(raw, (v) => v / 100));

  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = PHYSICS_DT;
  grid.addCollider(world);
  addRails(world, info.rails, info.route);

  // The route, with distance along it for every point.
  const route = info.route;
  const dist = new Float32Array(route.length);
  for (let i = 1; i < route.length; i++) dist[i] = dist[i - 1] + Math.hypot(route[i][0] - route[i - 1][0], route[i][2] - route[i - 1][2]);
  const length = dist[route.length - 1];
  let nearest = 0;
  /**
   * Route point nearest a position. Searches around the last known point so that where the route
   * passes close to itself, progress cannot jump from one pass to the other.
   */
  const locate = (x: number, z: number) => {
    let best = nearest;
    let bd = Infinity;
    for (let i = Math.max(0, nearest - 25); i <= Math.min(route.length - 1, nearest + 40); i++) {
      const d = (route[i][0] - x) ** 2 + (route[i][2] - z) ** 2;
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    return (nearest = best);
  };
  const poseAt = (i: number) => {
    const a = Math.min(route.length - 4, Math.max(0, i));
    const [x, y, z] = route[a];
    return { x, y: y + 0.7, z, yaw: yawFromDirection(route[a + 3][0] - x, route[a + 3][2] - z) };
  };

  const lod = opts.params.get('lod') ?? (opts.touch ? sceneDef.touch : sceneDef.desktop);
  const chunks = sceneDef.lods[lod] ?? sceneDef.lods[sceneDef.touch];

  return {
    world,
    // Stone paving: more grip than gravel, little rolling drag.
    surfaceAt: () => ({ mu: 1.0, rolling: 0.014 }),
    heightAt: (x, z) => grid.heightAt(x, z),
    length,
    spawn() {
      nearest = 0;
      return poseAt(3);
    },
    respawn: (x, z) => poseAt(locate(x, z)),
    progress: (x, z) => dist[locate(x, z)],
    aim(x, z, lookahead) {
      const i = locate(x, z) + Math.round(lookahead);
      return i >= route.length - 6 ? null : { x: route[i][0], z: route[i][2] };
    },
    async load(renderer, scene) {
      scene.add(new SparkRenderer({ renderer }));
      await Promise.all(
        [...chunks, sceneDef.env].map(async (chunk) => {
          const mesh = new SplatMesh({ url: `${base}${chunk}.sog` });
          // SuperSplat scenes are stored Y-down; turn them the right way up.
          mesh.quaternion.set(0, 0, 1, 0);
          mesh.scale.setScalar(info.scale);
          await mesh.initialized;
          scene.add(mesh);
        }),
      );
    },
    update() {},
    look: {
      background: new Color(0.62, 0.74, 0.9),
      fog: null,
      displayReferred: true,
      credit: sceneDef.credit,
    },
  };
}
