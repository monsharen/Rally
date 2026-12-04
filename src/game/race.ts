/**
 * A timed run of one stage: countdown, clock, finish, best time.
 * The best time per stage is kept in the browser's local storage.
 */
export type Phase = 'waiting' | 'countdown' | 'racing' | 'finished';

export type RaceEvent = { type: 'count'; n: number } | { type: 'go' } | { type: 'finish'; time: number; best: boolean };

export class Race {
  phase: Phase = 'waiting';
  /** Seconds on the clock for the current run. */
  time = 0;
  /** Best finished time for this stage, if any. */
  best: number | null;
  /** 0..1 along the stage. */
  progress = 0;
  private countdown = 0;
  private lastCount = 0;
  private storageKey: string;

  constructor(stageName: string, private length: number) {
    this.storageKey = `rally.best.${stageName}`;
    const saved = Number(safeStorage()?.getItem(this.storageKey));
    this.best = Number.isFinite(saved) && saved > 0 ? saved : null;
  }

  /** Driver input is ignored (and the car held) until the lights go out. */
  get locked(): boolean {
    return this.phase !== 'racing';
  }

  /** Begin (or begin again): 3-2-1 from the start line. */
  start(): void {
    this.phase = 'countdown';
    this.countdown = 3.2;
    this.lastCount = 4;
    this.time = 0;
    this.progress = 0;
  }

  update(dt: number, metresAlong: number): RaceEvent[] {
    const events: RaceEvent[] = [];
    if (this.phase === 'countdown') {
      this.countdown -= dt;
      const n = Math.ceil(this.countdown);
      if (n < this.lastCount && n >= 1) events.push({ type: 'count', n });
      this.lastCount = n;
      if (this.countdown <= 0) {
        this.phase = 'racing';
        events.push({ type: 'go' });
      }
    } else if (this.phase === 'racing') {
      this.time += dt;
      this.progress = Math.min(1, metresAlong / this.length);
      if (metresAlong >= this.length - 4) {
        this.phase = 'finished';
        this.progress = 1;
        const best = this.best === null || this.time < this.best;
        if (best) {
          this.best = this.time;
          safeStorage()?.setItem(this.storageKey, String(this.time));
        }
        events.push({ type: 'finish', time: this.time, best });
      }
    }
    return events;
  }
}

function safeStorage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null; // private mode / blocked storage: play on without saving
  }
}

/** 83.456 -> "1:23.46" */
export function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds - m * 60;
  return `${m}:${s.toFixed(2).padStart(5, '0')}`;
}
