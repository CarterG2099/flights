import { describe, expect, it } from 'vitest';
import { legDuration, minutesBetween, passes, stopsOf } from '../src/fares';
import { opt, seg } from './fixtures';

// SLC 08:00 MT -> DEN 09:30 MT (90 min), layover 2h30, DEN 12:00 -> MAN 05:00+1 local (9h flying).
const connecting = opt(800, [
  seg('SLC', 'DEN', '2027-04-10T08:00', '2027-04-10T09:30', 90),
  seg('DEN', 'MAN', '2027-04-10T12:00', '2027-04-11T05:00', 540),
]);

describe('legDuration', () => {
  it('adds flying time and layovers, ignoring the time-zone gap between ends', () => {
    // 90 + 150 + 540. Naive arrival-minus-departure would say 21h.
    expect(legDuration(connecting.segments)).toBe(780);
  });

  it('handles a layover across midnight', () => {
    expect(minutesBetween('2027-04-10T23:30', '2027-04-11T01:00')).toBe(90);
  });
});

describe('passes', () => {
  it('counts stops as segments minus one', () => {
    expect(stopsOf(connecting)).toBe(1);
  });

  it('rejects too many stops', () => {
    expect(passes(connecting, { maxStops: 0, maxHours: null })).toBe(false);
    expect(passes(connecting, { maxStops: 1, maxHours: null })).toBe(true);
  });

  it('rejects trips longer than the hour limit, at the exact boundary', () => {
    expect(passes(connecting, { maxStops: null, maxHours: 13 })).toBe(true); // 780 = 13h
    expect(passes(connecting, { maxStops: null, maxHours: 12 })).toBe(false);
  });

  it('rejects an option with no segments', () => {
    expect(passes(opt(1, []), { maxStops: null, maxHours: null })).toBe(false);
  });
});
