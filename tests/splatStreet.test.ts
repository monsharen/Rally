import RAPIER from '@dimforge/rapier3d-compat';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { Car } from '../src/vehicle/car';
import { HeightGrid } from '../src/world/heightGrid';
import { addRails } from '../src/stages/splatStreet';
import { initPhysics, PHYSICS_DT } from '../src/world/physicsWorld';

function loadStage(name: string) {
  const dir = new URL(`../public/splats/${name}/`, import.meta.url);
  const info = JSON.parse(readFileSync(new URL('ground.json', dir), 'utf8'));
  const bytes = readFileSync(new URL('ground.bin', dir));
  const raw = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
  const grid = new HeightGrid(info.nx, info.nz, info.cell, info.originX, info.originZ, Float32Array.from(raw, (v) => v / 100));
  return { info, raw, grid, route: info.route as [number, number, number][], rails: info.rails as [number, number, number][][] };
}

/** Drives the route with a simple look-ahead driver; returns how far along it got and the time taken. */
function drive(name: string, cruise: number, seconds: number) {
  const { grid, route, rails } = loadStage(name);
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = PHYSICS_DT;
  grid.addCollider(world);
  addRails(world, rails, route);
  const car = new Car(world, () => ({ mu: 1, rolling: 0.014 }));
  car.reset(route[3][0], route[3][1] + 0.7, route[3][2], Math.atan2(-(route[6][0] - route[3][0]), -(route[6][2] - route[3][2])));
  let nearest = 3;
  let steps = 0;
  let stuck = 0;
  let reverse = 0;
  for (; steps < 120 * seconds && nearest < route.length - 8; steps++) {
    const p = car.body.translation();
    for (let i = nearest; i <= Math.min(route.length - 1, nearest + 30); i++) {
      if ((route[i][0] - p.x) ** 2 + (route[i][2] - p.z) ** 2 < (route[nearest][0] - p.x) ** 2 + (route[nearest][2] - p.z) ** 2) nearest = i;
    }
    const look = Math.min(route.length - 1, nearest + 4 + Math.round(Math.abs(car.speed) * 0.3));
    const r = car.body.rotation();
    const yaw = Math.atan2(2 * (r.w * r.y + r.x * r.z), 1 - 2 * (r.y * r.y + r.x * r.x));
    const bearing = (i: number, j: number) => Math.atan2(-(route[j][0] - route[i][0]), -(route[j][2] - route[i][2]));
    const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
    const err = wrap(Math.atan2(-(route[look][0] - p.x), -(route[look][2] - p.z)) - yaw);
    // Slow down for the bend coming up, like a driver reading the road.
    const a0 = Math.min(route.length - 3, nearest + 2);
    const a1 = Math.min(route.length - 1, nearest + 16);
    const bend = Math.abs(wrap(bearing(a1 - 2, a1) - bearing(a0, a0 + 2)));
    const target = Math.max(3.5, cruise - bend * 9 - Math.abs(err) * 12);
    // If pinned against a rail, back off for a moment.
    if (Math.abs(car.speed) < 0.4) stuck++;
    else stuck = 0;
    if (stuck > 150) reverse = 110;
    if (reverse > 0) {
      reverse--;
      stuck = 0;
      car.step(PHYSICS_DT, { steer: Math.max(-1, Math.min(1, err * 2.5)), throttle: 0, brake: 1, handbrake: 0 });
    } else {
      car.step(PHYSICS_DT, {
        steer: Math.max(-1, Math.min(1, -err * 2.5)),
        throttle: car.speed < target ? 1 : 0,
        brake: car.speed > target + 2 ? 0.8 : 0,
        handbrake: 0,
      });
    }
    world.step();
  }
  return { reached: nearest / (route.length - 1), time: steps / 120, y: car.body.translation().y, grid, car };
}

describe('scanned stages', () => {
  beforeAll(initPhysics);

  for (const name of ['muggia', 'hvar']) {
    it(`${name}: ground data matches its description`, () => {
      const { info, raw, grid, route } = loadStage(name);
      expect(raw.length).toBe(info.nx * info.nz);
      expect(route.length).toBeGreaterThan(50);
      // Every route point sits on open ground at the recorded height.
      for (const [x, y, z] of route) expect(Math.abs(grid.heightAt(x, z) - y)).toBeLessThan(0.8);
    });
  }

  it('hvar: car can drive the length of the quay', () => {
    expect(drive('hvar', 14, 20).reached).toBeGreaterThan(0.9);
  });

  it('muggia: car can drive the whole route, hills included', () => {
    const run = drive('muggia', 11, 150);
    expect(run.reached).toBeGreaterThan(0.97);
    expect(run.time).toBeLessThan(140);
  });
});
