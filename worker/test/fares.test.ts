import { describe, expect, it } from 'vitest';
import { fastestByRoute, legDuration, minutesBetween, overnights, passes, sensible, stopsOf } from '../src/fares';
import { nonstop, opt, seg } from './fixtures';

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

describe('overnights', () => {
  const via = (arr: string, dep: string) => [seg('SLC', 'LAX', '2027-04-10T08:00', arr, 90), seg('LAX', 'LIM', dep, '2027-04-11T20:00', 480)];

  it('counts a layover of four hours or more that runs past midnight', () => {
    expect(overnights(via('2027-04-10T22:00', '2027-04-11T02:00'))).toBe(1);
  });

  it('ignores a short layover across midnight and a long one in the daytime', () => {
    expect(overnights(via('2027-04-10T23:00', '2027-04-11T02:59'))).toBe(0);
    expect(overnights(via('2027-04-10T09:30', '2027-04-10T19:30'))).toBe(0);
  });
});

describe('very slow trips', () => {
  const lima = (price: number, hours: number) => nonstop(price, 'SLC', 'LIM', '2027-04-10T08:00', hours * 60);
  // The Lima trip seen in a real search: two nights in airports, 54 hours, against 13 for the fastest.
  const twoNights = opt(400, [
    seg('SLC', 'LAX', '2027-04-10T08:00', '2027-04-10T09:30', 90),
    seg('LAX', 'MEX', '2027-04-11T01:00', '2027-04-11T06:00', 300),
    seg('MEX', 'LIM', '2027-04-12T08:00', '2027-04-12T14:00', 360),
  ]);

  it('hides a trip over twice the route\'s fastest, but not one at exactly twice', () => {
    expect(sensible(lima(500, 26), 13 * 60, {})).toBe(true);
    expect(sensible(lima(400, 27), 13 * 60, {})).toBe(false);
  });

  it('hides more than one overnight layover, however fast the route is', () => {
    expect(overnights(twoNights.segments)).toBe(2);
    expect(sensible(twoNights, undefined, {})).toBe(false);
  });

  it('shows everything when the search turns it off', () => {
    expect(sensible(lima(400, 27), 13 * 60, { hideSlow: false })).toBe(true);
    expect(sensible(twoNights, 13 * 60, { hideSlow: false })).toBe(true);
  });

  it("finds each route's fastest trip across every date, within the search's own limits", () => {
    const p = { maxStops: null, maxHours: 20 };
    const fastest = fastestByRoute(
      [
        { from: 'SLC', to: 'LIM', options: [lima(500, 15), lima(900, 30)] },
        { from: 'SLC', to: 'LIM', options: [lima(600, 13)] },
        { from: 'SLC', to: 'UIO', options: [lima(700, 25)] }, // over the 20-hour limit, so no fastest
      ],
      p,
    );
    expect([...fastest]).toEqual([['SLC>LIM', 13 * 60]]);
  });
});
