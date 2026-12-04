/**
 * All sound is synthesised with Web Audio - no audio files.
 *  - Engine: two detuned oscillators whose pitch follows rpm, through a low-pass that opens with throttle.
 *  - Tyres: band-passed noise that rises as the tyres slide.
 *  - Road: low rumble that rises with speed.
 *  - One-shots: impact thump, countdown beeps, finish chime.
 * Browsers only allow audio after a tap or key press, so call unlock() from one.
 */
export interface CarSound {
  rpm: number;
  throttle: number;
  /** m/s */
  speed: number;
  /** Largest tyre slip, where 1 is the limit of grip. */
  slip: number;
  grounded: boolean;
}

export class GameAudio {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private oscA!: OscillatorNode;
  private oscB!: OscillatorNode;
  private engineGain!: GainNode;
  private engineFilter!: BiquadFilterNode;
  private skidGain!: GainNode;
  private roadGain!: GainNode;
  private noise!: AudioBuffer;
  muted = false;

  /** Create the audio graph. Safe to call more than once. */
  unlock(): void {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = (this.ctx = new Ctx());
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.8;
    const limiter = ctx.createDynamicsCompressor();
    this.master.connect(limiter).connect(ctx.destination);

    // Engine.
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.Q.value = 1.2;
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    this.oscA = ctx.createOscillator();
    this.oscA.type = 'sawtooth';
    this.oscB = ctx.createOscillator();
    this.oscB.type = 'square';
    const subGain = ctx.createGain();
    subGain.gain.value = 0.5;
    this.oscA.connect(this.engineFilter);
    this.oscB.connect(subGain).connect(this.engineFilter);
    this.engineFilter.connect(this.engineGain).connect(this.master);
    this.oscA.start();
    this.oscB.start();

    // Shared noise source for tyres and road.
    this.noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const skidFilter = ctx.createBiquadFilter();
    skidFilter.type = 'bandpass';
    skidFilter.frequency.value = 1100;
    skidFilter.Q.value = 2.5;
    this.skidGain = ctx.createGain();
    this.skidGain.gain.value = 0;
    const roadFilter = ctx.createBiquadFilter();
    roadFilter.type = 'lowpass';
    roadFilter.frequency.value = 160;
    this.roadGain = ctx.createGain();
    this.roadGain.gain.value = 0;
    src.connect(skidFilter).connect(this.skidGain).connect(this.master);
    src.connect(roadFilter).connect(this.roadGain).connect(this.master);
    src.start();
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : 0.8, this.ctx.currentTime, 0.02);
    return this.muted;
  }

  /** Call every frame with the car's state. */
  update(car: CarSound): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    // Flat-plane V8-ish: four firing pulses per two revolutions gives rpm / 30; one octave down for body.
    const f = Math.max(25, car.rpm / 30);
    this.oscA.frequency.setTargetAtTime(f, t, 0.03);
    this.oscB.frequency.setTargetAtTime(f * 0.501, t, 0.03);
    this.engineFilter.frequency.setTargetAtTime(350 + car.rpm * (0.25 + 0.75 * car.throttle), t, 0.05);
    this.engineGain.gain.setTargetAtTime(0.05 + 0.11 * car.throttle + 0.03 * (car.rpm / 7600), t, 0.05);
    const sliding = car.grounded ? Math.min(1, Math.max(0, (car.slip - 1.15) / 2)) * Math.min(1, Math.abs(car.speed) / 4) : 0;
    this.skidGain.gain.setTargetAtTime(sliding * 0.3, t, 0.06);
    this.roadGain.gain.setTargetAtTime(car.grounded ? Math.min(0.5, Math.abs(car.speed) / 60) : 0, t, 0.1);
  }

  /** Short tone: countdown and finish. */
  beep(freq: number, duration = 0.14, gain = 0.25): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    g.gain.setValueAtTime(gain, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
    osc.connect(g).connect(this.master);
    osc.start();
    osc.stop(ctx.currentTime + duration + 0.02);
  }

  finish(best: boolean): void {
    const notes = best ? [523, 659, 784, 1047] : [523, 659, 784];
    notes.forEach((f, i) => setTimeout(() => this.beep(f, 0.3, 0.22), i * 130));
  }

  /** Thump for hitting something; strength 0..1. */
  impact(strength: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 500 + 900 * strength;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.25 + 0.6 * strength, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
    src.connect(filter).connect(g).connect(this.master);
    src.start(ctx.currentTime, Math.random());
    src.stop(ctx.currentTime + 0.3);
  }
}
