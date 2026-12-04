import RAPIER from '@dimforge/rapier3d-compat';

/** A rectangular grid of ground heights at a world position; the physics ground for scanned stages. */
export class HeightGrid {
  constructor(
    readonly nx: number,
    readonly nz: number,
    readonly cell: number,
    readonly originX: number,
    readonly originZ: number,
    /** Heights in metres, indexed [iz * nx + ix]. */
    readonly h: Float32Array,
  ) {}

  heightAt(x: number, z: number): number {
    const fx = Math.min(this.nx - 1.0001, Math.max(0, (x - this.originX) / this.cell));
    const fz = Math.min(this.nz - 1.0001, Math.max(0, (z - this.originZ) / this.cell));
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const u = fx - ix;
    const v = fz - iz;
    const i = iz * this.nx + ix;
    const a = this.h[i];
    const b = this.h[i + 1];
    const c = this.h[i + this.nx];
    const d = this.h[i + this.nx + 1];
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  }

  /** Adds this grid to a physics world as a heightfield collider. */
  addCollider(world: RAPIER.World): void {
    const { nx, nz, cell } = this;
    // Rapier wants column-major data: for each x, all z.
    const data = new Float32Array(nx * nz);
    for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) data[ix * nz + iz] = this.h[iz * nx + ix];
    const sizeX = (nx - 1) * cell;
    const sizeZ = (nz - 1) * cell;
    world.createCollider(
      RAPIER.ColliderDesc.heightfield(nz - 1, nx - 1, data, { x: sizeX, y: 1, z: sizeZ })
        .setTranslation(this.originX + sizeX / 2, 0, this.originZ + sizeZ / 2)
        .setFriction(0.6)
        .setRestitution(0),
    );
  }
}
