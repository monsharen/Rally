import RAPIER from '@dimforge/rapier3d-compat';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { Car } from '../src/vehicle/car';
import { HeightGrid } from '../src/world/heightGrid';
import { initPhysics, PHYSICS_DT } from '../src/world/physicsWorld';

const dir = new URL('../public/splats/hvar/', import.meta.url);
const info = JSON.parse(readFileSync(new URL('ground.json', dir), 'utf8'));
const bytes = readFileSync(new URL('ground.bin', dir));
const raw = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
const grid = new HeightGrid(info.nx, info.nz, info.cell, info.originX, info.originZ, Float32Array.from(raw, (v) => v / 100));

describe('scanned harbour stage', () => {
  beforeAll(initPhysics);

  it('ground data matches its description', () => {
    expect(raw.length).toBe(info.nx * info.nz);
    expect(grid.heightAt(info.start[0], info.start[1])).toBeCloseTo(info.groundY, 0);
  });

  it('car can drive the length of the quay and is stopped by the walls', () => {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    world.timestep = PHYSICS_DT;
    grid.addCollider(world);
    const car = new Car(world, () => ({ mu: 1, rolling: 0.014 }));
    const [sx, sz] = info.start;
    const [ex, ez] = info.end;
    const len = Math.hypot(ex - sx, ez - sz);
    const dx = (ex - sx) / len;
    const dz = (ez - sz) / len;
    car.reset(sx + dx * 6, info.groundY + 0.7, sz + dz * 6, Math.atan2(-dx, -dz));
    let along = 0;
    for (let i = 0; i < 120 * 14; i++) {
      const p = car.body.translation();
      along = (p.x - sx) * dx + (p.z - sz) * dz;
      const off = (p.x - sx) * -dz + (p.z - sz) * dx; // metres right of the line
      const r = car.body.rotation();
      const yaw = Math.atan2(2 * (r.w * r.y + r.x * r.z), 1 - 2 * (r.y * r.y + r.x * r.x));
      let err = Math.atan2(-dx, -dz) - yaw;
      while (err > Math.PI) err -= 2 * Math.PI;
      while (err < -Math.PI) err += 2 * Math.PI;
      const steer = Math.max(-1, Math.min(1, -err * 2 - off * 0.15));
      car.step(PHYSICS_DT, { steer, throttle: car.speed < 14 ? 1 : 0, brake: 0, handbrake: 0 });
      world.step();
    }
    const p = car.body.translation();
    expect(along).toBeGreaterThan(len - 25); // got (nearly) to the far end...
    expect(along).toBeLessThan(len + 15); // ...and did not sail off into the unscanned area
    expect(p.y).toBeGreaterThan(info.groundY - 0.5);
    expect(p.y).toBeLessThan(info.groundY + 3);
  });
});
