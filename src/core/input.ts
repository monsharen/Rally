export interface DriverInput {
  /** -1 (left) .. 1 (right) */
  steer: number;
  throttle: number;
  brake: number;
  handbrake: number;
}

/**
 * Keyboard, gamepad and phone input.
 *  - Keyboard steering is rate-limited so it behaves like an analog axis.
 *  - Touch: hold the right half of the screen to accelerate, the left half to brake.
 *  - Tilt: turn the phone like a steering wheel (needs enableTilt() from a tap, for iOS).
 */
export class Input {
  readonly state: DriverInput = { steer: 0, throttle: 0, brake: 0, handbrake: 0 };
  private keys = new Set<string>();
  private pressed = new Set<string>();
  /** Active touches: pointer id -> true if on the right half of the screen. */
  private touches = new Map<number, boolean>();
  /** Steering from device tilt, or null when no tilt sensor is reporting. */
  private tilt: number | null = null;
  /** Degrees of wheel rotation for full lock. */
  tiltLock = 32;

  constructor() {
    window.addEventListener('keydown', (e) => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
      if (!e.repeat) this.pressed.add(e.code);
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => {
      this.keys.clear();
      this.touches.clear();
    });
  }

  /** Route touches on an element to throttle (right half) and brake (left half). */
  attachTouch(el: HTMLElement): void {
    const down = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') return;
      e.preventDefault();
      this.touches.set(e.pointerId, e.clientX > window.innerWidth / 2);
    };
    const up = (e: PointerEvent) => this.touches.delete(e.pointerId);
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', (e) => {
      if (this.touches.has(e.pointerId)) this.touches.set(e.pointerId, e.clientX > window.innerWidth / 2);
    });
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  /** Simulate a key press (for on-screen buttons). */
  press(code: string): void {
    this.pressed.add(code);
  }

  /**
   * Start tilt steering. Must be called from a tap: iOS only grants motion access on a user gesture.
   * Returns false if the device has no orientation sensor or access was refused.
   */
  async enableTilt(): Promise<boolean> {
    const DOE = window.DeviceOrientationEvent as (typeof DeviceOrientationEvent & { requestPermission?: () => Promise<string> }) | undefined;
    if (!DOE) return false;
    if (typeof DOE.requestPermission === 'function') {
      try {
        if ((await DOE.requestPermission()) !== 'granted') return false;
      } catch {
        return false;
      }
    }
    window.addEventListener('deviceorientation', (e) => {
      if (e.beta === null || e.gamma === null) return;
      // Direction of "up" in the plane of the screen, from the device's point of view...
      const b = (e.beta * Math.PI) / 180;
      const g = (e.gamma * Math.PI) / 180;
      const upX = -Math.sin(g) * Math.cos(b);
      const upY = Math.sin(b);
      if (Math.hypot(upX, upY) < 0.3) return; // lying flat: no meaningful wheel angle
      // ...compared with how the page is rotated gives how far the phone is turned like a wheel.
      const screenAngle = screen.orientation?.angle ?? (window as unknown as { orientation?: number }).orientation ?? 0;
      let roll = (Math.atan2(upX, upY) * 180) / Math.PI - screenAngle;
      roll = ((((roll + 180) % 360) + 360) % 360) - 180;
      const dead = 1.5;
      const mag = Math.max(0, Math.abs(roll) - dead) / (this.tiltLock - dead);
      this.tilt = -Math.sign(roll) * Math.min(1, mag);
    });
    return true;
  }

  /** True once per key press. */
  consume(code: string): boolean {
    return this.pressed.delete(code);
  }

  update(dt: number, speed: number): void {
    const k = this.keys;
    const s = this.state;
    const left = k.has('ArrowLeft') || k.has('KeyA');
    const right = k.has('ArrowRight') || k.has('KeyD');
    let throttle = k.has('ArrowUp') || k.has('KeyW') ? 1 : 0;
    let brake = k.has('ArrowDown') || k.has('KeyS') ? 1 : 0;
    let handbrake = k.has('Space') ? 1 : 0;

    const pad = navigator.getGamepads?.().find((p) => p && p.connected);
    let padSteer = 0;
    if (pad) {
      const ax = pad.axes[0] ?? 0;
      padSteer = Math.abs(ax) > 0.06 ? Math.sign(ax) * Math.pow(Math.abs(ax), 1.6) : 0;
      throttle = Math.max(throttle, pad.buttons[7]?.value ?? 0);
      brake = Math.max(brake, pad.buttons[6]?.value ?? 0);
      handbrake = Math.max(handbrake, pad.buttons[0]?.value ?? 0);
    }

    for (const right of this.touches.values()) {
      if (right) throttle = 1;
      else brake = 1;
    }

    if (padSteer !== 0) {
      s.steer = padSteer;
    } else if (this.tilt !== null && !left && !right) {
      // Tilt is already analog; just smooth sensor jitter.
      s.steer += (this.tilt - s.steer) * Math.min(1, dt * 14);
    } else {
      // Digital steering: slew towards the target, slower at speed so the car stays controllable.
      const target = (right ? 1 : 0) - (left ? 1 : 0);
      const limit = 1 / (1 + Math.abs(speed) / 28);
      const rate = (target === 0 || Math.sign(target) !== Math.sign(s.steer) ? 5.5 : 2.6) * dt;
      const goal = target * limit;
      s.steer += Math.max(-rate, Math.min(rate, goal - s.steer));
    }
    s.throttle = throttle;
    s.brake = brake;
    s.handbrake = handbrake;
  }
}
