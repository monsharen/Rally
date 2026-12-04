export interface DriverInput {
  /** -1 (left) .. 1 (right) */
  steer: number;
  throttle: number;
  brake: number;
  handbrake: number;
}

/** Keyboard + gamepad input. Keyboard steering is rate-limited so it behaves like an analog axis. */
export class Input {
  readonly state: DriverInput = { steer: 0, throttle: 0, brake: 0, handbrake: 0 };
  private keys = new Set<string>();
  private pressed = new Set<string>();

  constructor() {
    window.addEventListener('keydown', (e) => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
      if (!e.repeat) this.pressed.add(e.code);
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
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

    if (padSteer !== 0) {
      s.steer = padSteer;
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
