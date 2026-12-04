import { describe, expect, it } from 'vitest';
import { formatTime, Race } from '../src/game/race';

describe('race', () => {
  it('counts down, times the run, and records the best time', () => {
    const race = new Race('test', 100);
    expect(race.locked).toBe(true);
    race.start();
    const events: string[] = [];
    let t = 0;
    // 4 s of countdown, then drive at 20 m/s.
    for (let i = 0; i < 60 * 12 && race.phase !== 'finished'; i++) {
      const along = race.phase === 'racing' ? (t += 1 / 60) * 20 : 0;
      for (const e of race.update(1 / 60, along)) events.push(e.type === 'count' ? `count${e.n}` : e.type);
    }
    expect(events).toEqual(['count3', 'count2', 'count1', 'go', 'finish']);
    expect(race.phase).toBe('finished');
    expect(race.time).toBeGreaterThan(4.6);
    expect(race.time).toBeLessThan(5.0);
    expect(race.best).toBe(race.time);

    // A slower second run does not replace the best time.
    const best = race.best!;
    race.start();
    expect(race.time).toBe(0);
    for (let i = 0; i < 60 * 30 && race.phase !== 'finished'; i++) race.update(1 / 60, race.phase === 'racing' ? race.time * 10 : 0);
    expect(race.phase).toBe('finished');
    expect(race.time).toBeGreaterThan(best);
    expect(race.best).toBe(best);
  });

  it('formats times', () => {
    expect(formatTime(0)).toBe('0:00.00');
    expect(formatTime(83.456)).toBe('1:23.46');
  });
});
