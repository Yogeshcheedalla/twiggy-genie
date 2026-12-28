/**
 * Pin the clock for one test file.
 *
 * The seeded kitchens open 10:00-23:00 IST, and the open-hours check reads a real
 * clock by default, so a suite run at 06:00 fails the tests that expect open
 * restaurants - for a reason the data is honest about, not a bug in the code.
 * This fixes "now" at 13:00 IST on 28 December 2026, inside opening hours. The
 * running app keeps the real clock; only a test file that calls this moves it.
 */
import { setClock } from '../src/domain/clock.js';

export const FIXED_NOW = new Date('2026-12-28T13:00:00+05:30');

export function pinClock() {
  setClock(() => FIXED_NOW);
}
