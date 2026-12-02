import { describe, expect, it } from 'vitest';
import { buildItineraries, googleFlightsUrl } from '../src/itinerary';
import { cashLookup, lookupKey, southwestLookup } from '../src/plan';
import type { FareOption, Lookup } from '../src/types';
import { nonstop, opt, params, seg, southwest } from './fixtures';

const p = params();
const slcMan = cashLookup(p, 'SLC', 'MAN', { depart: '2027-04-10', ret: '2027-04-20' });
const denMan = cashLookup(p, 'DEN', 'MAN', { depart: '2027-04-10', ret: '2027-04-20' });
const outSame = southwestLookup('SLC', 'DEN', '2027-04-10');
const outBefore = southwestLookup('SLC', 'DEN', '2027-04-09');
const backSame = southwestLookup('DEN', 'SLC', '2027-04-20');
const backAfter = southwestLookup('DEN', 'SLC', '2027-04-21');
const ALL = [slcMan, denMan, outSame, outBefore, backSame, backAfter];

function build(entries: [Lookup, FareOption[]][], lookups: Lookup[] = ALL, over = p) {
  return buildItineraries(over, lookups, new Map(entries.map(([l, o]) => [lookupKey(l), o])));
}

// Delta DEN->MAN leaves 16:00; a Southwest landing at 13:00 is exactly the 3h buffer.
const delta = nonstop(600, 'DEN', 'MAN', '2027-04-10T16:00');

describe('buildItineraries', () => {
  it('prices a cash trip from home for every traveler', () => {
    const [t] = build([[slcMan, [nonstop(1400, 'SLC', 'MAN', '2027-04-10T09:00')]]]);
    expect(t).toMatchObject({ kind: 'cash', from: 'SLC', perPerson: 1400, total: 2800, buddy: null });
  });

  it('builds the Manchester trip: standby to Denver, Delta onward, and shows the savings', () => {
    const trips = build([
      [slcMan, [nonstop(1400, 'SLC', 'MAN', '2027-04-10T09:00')]],
      [denMan, [delta]],
      [outSame, [southwest('SLC', 'DEN', '2027-04-10T07:00', '2027-04-10T08:30'), southwest('SLC', 'DEN', '2027-04-10T11:30', '2027-04-10T13:00')]],
      [backSame, [southwest('DEN', 'SLC', '2027-04-20T18:00', '2027-04-20T19:30')]],
    ]);
    const buddy = trips.find((t) => t.kind === 'buddy')!;
    expect(trips[0]).toBe(buddy);
    expect(buddy.total).toBe(1200);
    expect(buddy.savings).toBe(2800 - 1200);
    expect(buddy.buddy!.out).toMatchObject({ date: '2027-04-10', offDay: false, flights: 2 });
    expect(buddy.buddy!.out.suggested!.arr).toBe('2027-04-10T13:00');
    expect(buddy.buddy!.back).toMatchObject({ date: '2027-04-20', offDay: false, flights: 1 });
  });

  it('falls back to the day before when no same-day standby leaves the buffer', () => {
    const [t] = build([
      [denMan, [delta]],
      [outSame, [southwest('SLC', 'DEN', '2027-04-10T11:31', '2027-04-10T13:01')]], // 2h59 before
      [outBefore, [southwest('SLC', 'DEN', '2027-04-09T18:00', '2027-04-09T19:30')]],
      [backSame, [southwest('DEN', 'SLC', '2027-04-20T18:00', '2027-04-20T19:30')]],
    ]);
    expect(t!.buddy!.out).toMatchObject({ date: '2027-04-09', offDay: true, suggested: null });
  });

  it('comes home the day after when Southwest has nothing on the return date', () => {
    const [t] = build([
      [denMan, [delta]],
      [outBefore, [southwest('SLC', 'DEN', '2027-04-09T18:00', '2027-04-09T19:30')]],
      [backAfter, [southwest('DEN', 'SLC', '2027-04-21T08:00', '2027-04-21T09:30')]],
    ]);
    expect(t!.buddy!.back).toMatchObject({ date: '2027-04-21', offDay: true });
  });

  it('drops a hub route Southwest does not fly, either direction', () => {
    expect(build([[denMan, [delta]], [backSame, [southwest('DEN', 'SLC', '2027-04-20T18:00', '2027-04-20T19:30')]]])).toEqual([]);
    expect(build([[denMan, [delta]], [outSame, [southwest('SLC', 'DEN', '2027-04-10T07:00', '2027-04-10T08:30')]]])).toEqual([]);
  });

  it('needs no return standby on a one-way trip', () => {
    const ow = params({ tripType: 'ow' });
    const l = cashLookup(ow, 'DEN', 'MAN', { depart: '2027-04-10', ret: null });
    const [t] = build(
      [[l, [delta]], [outSame, [southwest('SLC', 'DEN', '2027-04-10T07:00', '2027-04-10T08:30')]]],
      [l, outSame],
      ow,
    );
    expect(t!.buddy!.back).toBeNull();
  });

  it('skips fares that break the stop or hour limits and uses the next cheapest', () => {
    const tight = params({ maxStops: 0 });
    const twoStop = opt(300, [
      seg('SLC', 'JFK', '2027-04-10T06:00', '2027-04-10T12:00', 240),
      seg('JFK', 'MAN', '2027-04-10T18:00', '2027-04-11T07:00', 420),
    ]);
    const [t] = build([[slcMan, [twoStop, nonstop(1400, 'SLC', 'MAN', '2027-04-10T09:00')]]], [slcMan], tight);
    expect(t!.perPerson).toBe(1400);
  });

  it('keeps the cheapest date per route and sorts by total', () => {
    const later = cashLookup(p, 'SLC', 'MAN', { depart: '2027-04-11', ret: '2027-04-21' });
    const lhr = cashLookup(p, 'SLC', 'LHR', { depart: '2027-04-10', ret: '2027-04-20' });
    const trips = build(
      [
        [slcMan, [nonstop(1400, 'SLC', 'MAN', '2027-04-10T09:00')]],
        [later, [nonstop(1100, 'SLC', 'MAN', '2027-04-11T09:00')]],
        [lhr, [nonstop(1200, 'SLC', 'LHR', '2027-04-10T09:00')]],
      ],
      [slcMan, later, lhr],
    );
    expect(trips.map((t) => `${t.to}@${t.depart}`)).toEqual(['MAN@2027-04-11', 'LHR@2027-04-10']);
  });

  it('builds a Google Flights link a person can open', () => {
    expect(googleFlightsUrl(denMan)).toBe(
      'https://www.google.com/travel/flights?q=Flights%20from%20DEN%20to%20MAN%20on%202027-04-10%20through%202027-04-20',
    );
  });
});
