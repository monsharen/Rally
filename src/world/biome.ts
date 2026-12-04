import { valueNoise } from '../core/rng';

export const enum Biome {
  /** Dense broadleaf forest closing over the road. */
  Deciduous,
  /** Tall pine stand: bare trunks, light understory, long grass. */
  Pine,
  /** Clearing / field edge with a distant tree line. */
  Open,
}

/** Low-frequency scalar that decides the vegetation mix at a world position. */
export function biomeValue(x: number, z: number, seed: number): number {
  return valueNoise(x / 230 + 31.7, z / 230 - 12.3, seed + 11);
}

export function biomeFrom(v: number): Biome {
  return v < 0.46 ? Biome.Deciduous : v < 0.7 ? Biome.Pine : Biome.Open;
}
