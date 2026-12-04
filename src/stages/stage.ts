import type RAPIER from '@dimforge/rapier3d-compat';
import type { Color, FogExp2, Scene, Vector3, WebGLRenderer } from 'three';
import type { SurfaceFn } from '../vehicle/car';

export interface Pose {
  x: number;
  y: number;
  z: number;
  /** Heading about +Y; the car's forward (-Z) rotated by this. */
  yaw: number;
}

export interface StageOptions {
  seed: number;
  /** Phone / tablet: prefer lighter assets. */
  touch: boolean;
  params: URLSearchParams;
}

/** A drivable place: physics ground, scenery, and where the road goes. */
export interface Stage {
  world: RAPIER.World;
  surfaceAt: SurfaceFn;
  heightAt(x: number, z: number): number;
  /** Stage length in metres, start line to finish line. */
  length: number;
  /** Start-line pose; also rewinds route progress. */
  spawn(): Pose;
  /** A pose back on the road near a position (for the reset key). */
  respawn(x: number, z: number): Pose;
  /** Metres travelled along the route from the start line, for the position given. */
  progress(x: number, z: number): number;
  /** Point on the road `lookahead` metres beyond a position, for the autopilot; null at the end of the road. */
  aim(x: number, z: number, lookahead: number): { x: number; z: number } | null;
  /** Build scenery into the scene. */
  load(renderer: WebGLRenderer, scene: Scene): Promise<void>;
  update(camera: Vector3, time: number): void;
  look: {
    background: Color;
    fog: FogExp2 | null;
    /** Scenery is already display-ready colour (photos / splats): skip tone mapping for the world. */
    displayReferred: boolean;
    /** Attribution to show on screen. */
    credit?: string;
  };
}

export const yawFromDirection = (dx: number, dz: number) => Math.atan2(-dx, -dz);
