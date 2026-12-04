import RAPIER from '@dimforge/rapier3d-compat';
import { Quaternion, Vector3 } from 'three';
import type { DriverInput } from '../core/input';

/**
 * Rally car physics: a Rapier rigid body with our own suspension, tyre and drivetrain model.
 * Car-local axes: +X right, +Y up, -Z forward. The body origin is the centre of mass.
 */

const MASS = 1230;
const INERTIA = { x: 1850, y: 2050, z: 520 }; // pitch, yaw, roll (kg m^2)
const WHEEL_RADIUS = 0.36;
const WHEEL_INERTIA = 1.6;
const TRAVEL = 0.25;
const RAY_UP = 0.15; // extra ray length above the mount, to measure bump-stop compression
const SPRING = 36000;
const BUMP_STOP = 160000;
const DAMP_BUMP = 2600;
const DAMP_REBOUND = 3800;
const ANTIROLL = [11000, 7000]; // front, rear (N/m)
const MAX_STEER = (36 * Math.PI) / 180;
const BRAKE_TORQUE = [2900, 1700]; // per wheel, front / rear
const HANDBRAKE_TORQUE = 4500;
const CDA = 0.78;

const GEARS = [3.2, 2.3, 1.75, 1.38, 1.12];
const REVERSE = -3.0;
const FINAL = 4.4;
const IDLE = 1400;
const LAUNCH = 4300;
const REDLINE = 7600;
const DRIVELINE_EFF = 0.92;
const TORQUE_CURVE: [number, number][] = [
  [1000, 180], [2000, 300], [3000, 400], [4000, 425], [5000, 420], [6000, 390], [7000, 340], [7600, 290],
];

// Tyre: combined-slip curve normalised so the peak is at s = 1; it falls to ~0.7 when sliding,
// which is what makes a loose-surface car happy to drift.
const TYRE_C = 1.5;
const TYRE_B = Math.tan(Math.PI / (2 * TYRE_C));
const PEAK_SLIP_RATIO = 0.16;
const PEAK_SLIP_ANGLE = 0.19;
const tyreCurve = (s: number) => Math.sin(TYRE_C * Math.atan(TYRE_B * s));

export interface Surface {
  mu: number;
  rolling: number;
}
export type SurfaceFn = (x: number, z: number) => Surface;

export interface WheelState {
  mount: Vector3;
  front: boolean;
  /** Suspension compression, 0..TRAVEL (clamped for visuals). */
  compression: number;
  angVel: number;
  spin: number;
  steer: number;
  grounded: boolean;
  slip: number;
  load: number;
}

function engineTorque(rpm: number): number {
  const c = TORQUE_CURVE;
  if (rpm <= c[0][0]) return c[0][1];
  for (let i = 1; i < c.length; i++) {
    if (rpm <= c[i][0]) {
      const t = (rpm - c[i - 1][0]) / (c[i][0] - c[i - 1][0]);
      return c[i - 1][1] + (c[i][1] - c[i - 1][1]) * t;
    }
  }
  return 0;
}

export class Car {
  static readonly WHEEL_RADIUS = WHEEL_RADIUS;
  static readonly TRAVEL = TRAVEL;
  /** Suspension compression when the car sits at rest. */
  static readonly STATIC_COMPRESSION = (MASS * 9.81) / 4 / SPRING;
  static readonly REDLINE = REDLINE;

  readonly body: RAPIER.RigidBody;
  readonly wheels: WheelState[];
  /** 1..5 forward, -1 reverse. */
  gear = 1;
  rpm = IDLE;
  /** Signed forward speed (m/s). */
  speed = 0;
  /** Throttle actually applied this step (after gearbox logic), 0..1. */
  throttle = 0;

  private shiftTimer = 0;
  private ray = new RAPIER.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });

  // Scratch vectors (no per-step allocation).
  private pos = new Vector3();
  private quat = new Quaternion();
  private up = new Vector3();
  private fwd = new Vector3();
  private lin = new Vector3();
  private ang = new Vector3();
  private v0 = new Vector3();
  private v1 = new Vector3();
  private v2 = new Vector3();
  private wf = new Vector3();
  private ws = new Vector3();
  private hitP = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
  private hitN = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
  private rawComp = [0, 0, 0, 0];
  private fz = [0, 0, 0, 0];

  constructor(
    private world: RAPIER.World,
    private surfaceAt: SurfaceFn = () => ({ mu: 0.85, rolling: 0.02 }),
  ) {
    const desc = RAPIER.RigidBodyDesc.dynamic()
      .setCanSleep(false)
      .setLinearDamping(0.01)
      .setAngularDamping(0.05)
      .setAdditionalMassProperties(MASS, { x: 0, y: 0, z: 0 }, INERTIA, { x: 0, y: 0, z: 0, w: 1 });
    this.body = world.createRigidBody(desc);
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(0.88, 0.36, 2.2).setTranslation(0, 0.26, -0.225).setDensity(0).setFriction(0.35).setRestitution(0.05),
      this.body,
    );
    const mk = (x: number, z: number, front: boolean): WheelState => ({
      mount: new Vector3(x, 0, z),
      front,
      compression: 0,
      angVel: 0,
      spin: 0,
      steer: 0,
      grounded: false,
      slip: 0,
      load: 0,
    });
    // FL, FR, RL, RR
    // Wheel positions match the car model (track 1.66 m, wheelbase 2.65 m), with 48 % of the weight on the front axle.
    this.wheels = [mk(-0.83, -1.38, true), mk(0.83, -1.38, true), mk(-0.83, 1.275, false), mk(0.83, 1.275, false)];
  }

  /** Teleport to a pose (yaw about +Y, forward = -Z rotated by yaw) and zero all motion. */
  reset(x: number, y: number, z: number, yaw: number): void {
    this.body.setTranslation({ x, y, z }, true);
    this.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    for (const w of this.wheels) w.angVel = 0;
    this.gear = 1;
    this.shiftTimer = 0;
  }

  /** Advance the car model by dt and push the resulting forces into the rigid body. Call before world.step(). */
  step(dt: number, input: DriverInput): void {
    const body = this.body;
    const { pos, quat, up, fwd, lin, ang } = this;
    const t = body.translation();
    const r = body.rotation();
    const lv = body.linvel();
    const av = body.angvel();
    pos.set(t.x, t.y, t.z);
    quat.set(r.x, r.y, r.z, r.w);
    lin.set(lv.x, lv.y, lv.z);
    ang.set(av.x, av.y, av.z);
    up.set(0, 1, 0).applyQuaternion(quat);
    fwd.set(0, 0, -1).applyQuaternion(quat);
    this.speed = lin.dot(fwd);

    // --- Driver inputs -> throttle / brake, with brake-to-reverse at standstill.
    if (this.gear !== -1 && input.brake > 0.2 && input.throttle < 0.05 && this.speed < 0.8) this.gear = -1;
    else if (this.gear === -1 && input.throttle > 0.2 && this.speed > -0.8) this.gear = 1;
    const reversing = this.gear === -1;
    let throttle = reversing ? input.brake : input.throttle;
    const brake = reversing ? input.throttle : input.brake;

    // --- Drivetrain: locked 4WD, clutch slip faked by a launch-rpm floor.
    let avgW = 0;
    for (const w of this.wheels) avgW += w.angVel * 0.25;
    const total = (reversing ? REVERSE : GEARS[this.gear - 1]) * FINAL;
    const wheelRpm = avgW * total * 9.5493;
    this.shiftTimer -= dt;
    if (!reversing && this.shiftTimer <= 0) {
      if (wheelRpm > 7050 && this.gear < GEARS.length) {
        this.gear++;
        this.shiftTimer = 0.35;
      } else if (this.gear > 1 && wheelRpm < 4000) {
        this.gear--;
        this.shiftTimer = 0.35;
      }
    }
    if (this.shiftTimer > 0.25) throttle = 0; // torque cut while the dog box engages
    this.throttle = throttle;
    const rpm = Math.max(wheelRpm, IDLE + throttle * (LAUNCH - IDLE));
    let engine = rpm < REDLINE ? throttle * engineTorque(rpm) : 0;
    if (wheelRpm > IDLE + 300) engine -= (1 - throttle) * (35 + rpm * 0.011);
    const driveTorque = (engine * total * DRIVELINE_EFF) / 4;
    this.rpm += (Math.min(rpm, REDLINE) - this.rpm) * Math.min(1, dt * 18);

    // --- Suspension rays.
    const maxLen = RAY_UP + TRAVEL + WHEEL_RADIUS;
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      const o = this.v0.copy(w.mount).applyQuaternion(quat).add(pos).addScaledVector(up, RAY_UP);
      this.ray.origin.x = o.x; this.ray.origin.y = o.y; this.ray.origin.z = o.z;
      this.ray.dir.x = -up.x; this.ray.dir.y = -up.y; this.ray.dir.z = -up.z;
      const hit = this.world.castRayAndGetNormal(this.ray, maxLen, true, undefined, undefined, undefined, body);
      if (hit && hit.normal.y > 0.3) {
        w.grounded = true;
        this.rawComp[i] = maxLen - hit.timeOfImpact;
        this.hitP[i].copy(o).addScaledVector(up, -hit.timeOfImpact);
        this.hitN[i].set(hit.normal.x, hit.normal.y, hit.normal.z);
      } else {
        w.grounded = false;
        this.rawComp[i] = 0;
      }
      w.compression = Math.min(TRAVEL, this.rawComp[i]);
    }

    // --- Vertical loads: spring + damper + bump stop, then anti-roll bars.
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      if (!w.grounded) {
        this.fz[i] = 0;
        continue;
      }
      const c = this.rawComp[i];
      this.pointVelocity(this.hitP[i], this.v1);
      const compVel = -this.v1.dot(this.hitN[i]);
      let f = SPRING * c + (compVel > 0 ? DAMP_BUMP : DAMP_REBOUND) * compVel;
      if (c > TRAVEL) f += BUMP_STOP * (c - TRAVEL);
      this.fz[i] = Math.max(0, f);
    }
    for (let axle = 0; axle < 2; axle++) {
      const l = axle * 2;
      const rr = l + 1;
      if (!this.wheels[l].grounded && !this.wheels[rr].grounded) continue;
      const d = ANTIROLL[axle] * (this.wheels[l].compression - this.wheels[rr].compression);
      this.fz[l] = Math.max(0, this.fz[l] + d);
      this.fz[rr] = Math.max(0, this.fz[rr] - d);
    }

    // --- Tyres.
    const steerAngle = -input.steer * MAX_STEER;
    const staticLoad = (MASS * 9.81) / 4;
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      w.steer = w.front ? steerAngle : 0;
      w.load = this.fz[i];
      const brakeT = brake * BRAKE_TORQUE[w.front ? 0 : 1] + (w.front ? 0 : input.handbrake * HANDBRAKE_TORQUE);
      let fx = 0;
      let stiff = 0;
      w.slip = 0;

      if (w.grounded && this.fz[i] > 0) {
        const n = this.hitN[i];
        const p = this.hitP[i];
        const Fz = this.fz[i];
        // Wheel heading projected onto the contact plane.
        const wf = this.wf.copy(fwd);
        if (w.steer !== 0) wf.applyAxisAngle(up, w.steer);
        wf.addScaledVector(n, -wf.dot(n)).normalize();
        const ws = this.ws.crossVectors(wf, n);
        const v = this.pointVelocity(p, this.v1);
        const vx = v.dot(wf);
        const vy = v.dot(ws);

        const surf = this.surfaceAt(p.x, p.z);
        const mu = surf.mu * Math.max(0.6, 1 - 0.09 * (Fz / staticLoad - 1));
        const vden = Math.max(Math.abs(vx), 2);
        const sx = (w.angVel * WHEEL_RADIUS - vx) / vden / PEAK_SLIP_RATIO;
        const sy = Math.atan2(vy, Math.abs(vx) + 1) / PEAK_SLIP_ANGLE;
        const s = Math.hypot(sx, sy);
        w.slip = s;
        let fy = 0;
        if (s > 1e-5) {
          const F = mu * Fz * tyreCurve(s);
          fx = (F * sx) / s;
          fy = (-F * sy) / s;
        }
        // Don't let the lateral force overshoot zero sideways velocity within one step (low-speed stability).
        const cap = (0.5 * (Fz / 9.81) * Math.abs(vy)) / dt;
        if (Math.abs(fy) > cap) fy = Math.sign(fy) * cap;
        stiff = (mu * Fz * TYRE_B * TYRE_C * WHEEL_RADIUS) / (PEAK_SLIP_RATIO * vden);

        // Rolling resistance acts on the body directly.
        const roll = -Math.sign(vx) * Math.min(1, Math.abs(vx)) * surf.rolling * Fz;
        const imp = this.v2
          .copy(n).multiplyScalar(Fz)
          .addScaledVector(wf, fx + roll)
          .addScaledVector(ws, fy)
          .multiplyScalar(dt);
        body.applyImpulseAtPoint(imp, p, true);
      }

      // Wheel spin: implicit in the tyre's slip stiffness so it stays stable at 120 Hz.
      w.angVel += (dt * (driveTorque - fx * WHEEL_RADIUS)) / (WHEEL_INERTIA + dt * WHEEL_RADIUS * stiff);
      const db = (brakeT * dt) / WHEEL_INERTIA;
      w.angVel = Math.abs(w.angVel) <= db ? 0 : w.angVel - Math.sign(w.angVel) * db;
      w.spin += w.angVel * dt;
    }

    // --- Aero drag.
    const sp = lin.length();
    if (sp > 0.1) body.applyImpulse(this.v2.copy(lin).multiplyScalar(-0.5 * 1.2 * CDA * sp * dt), true);
  }

  private pointVelocity(p: Vector3, out: Vector3): Vector3 {
    return out.copy(p).sub(this.pos).cross(this.ang).negate().add(this.lin);
  }
}
