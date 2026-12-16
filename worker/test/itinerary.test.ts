import { describe, expect, it } from 'vitest';
import { buildItineraries, googleFlightsUrl } from '../src/itinerary';
import { cashLookup, lookupKey, returnLookup, southwestLookup } from '../src/plan';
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

// Delta DEN->MAN leaves 16:00; a Southwest landing at 15:00 is exactly the default hour at the hub.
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
    expect(buddy.buddy!.out).toMatchObject({ date: '2027-04-10', offDay: false, flights: 2, backups: 1, risk: 'tight', backupPrice: 99 });
    // The earliest, so the 11:30 is left if you're bumped.
    expect(buddy.buddy!.out.suggested!.arr).toBe('2027-04-10T08:30');
    expect(buddy.buddy!.back).toMatchObject({ date: '2027-04-20', offDay: false, flights: 1 });
  });

  it('measures savings against cash to the same destination, not the cheapest cash trip anywhere', () => {
    const slcUio = cashLookup(p, 'SLC', 'UIO', { depart: '2027-04-10', ret: '2027-04-20' });
    const denUio = cashLookup(p, 'DEN', 'UIO', { depart: '2027-04-10', ret: '2027-04-20' });
    const denLim = cashLookup(p, 'DEN', 'LIM', { depart: '2027-04-10', ret: '2027-04-20' });
    const southwestBothWays: [Lookup, FareOption[]][] = [
      [outSame, [southwest('SLC', 'DEN', '2027-04-10T07:00', '2027-04-10T08:30')]],
      [backSame, [southwest('DEN', 'SLC', '2027-04-20T18:00', '2027-04-20T19:30')]],
    ];
    const trips = build(
      [
        [slcMan, [nonstop(700, 'SLC', 'MAN', '2027-04-10T09:00')]], // the cheapest cash trip anywhere: 1400 for two
        [slcUio, [nonstop(900, 'SLC', 'UIO', '2027-04-10T09:00')]], // 1800 for two
        [denUio, [nonstop(600, 'DEN', 'UIO', '2027-04-10T16:00')]], // 1200 for two
        [denLim, [nonstop(500, 'DEN', 'LIM', '2027-04-10T16:00')]], // no cash trip to Lima
        ...southwestBothWays,
      ],
      [...ALL, slcUio, denUio, denLim],
    );
    const buddyTo = (to: string) => trips.find((t) => t.kind === 'buddy' && t.to === to)!;
    expect(buddyTo('UIO').savings).toBe(1800 - 1200);
    expect(buddyTo('LIM').savings).toBeNull();
  });

  it('skips a cheap trip that takes far longer than the route allows, and says so', () => {
    const slcLim = cashLookup(p, 'SLC', 'LIM', { depart: '2027-04-10', ret: '2027-04-20' });
    const slcLimLater = cashLookup(p, 'SLC', 'LIM', { depart: '2027-04-11', ret: '2027-04-21' });
    const results: [Lookup, FareOption[]][] = [
      [slcLim, [nonstop(500, 'SLC', 'LIM', '2027-04-10T08:00', 54 * 60), nonstop(700, 'SLC', 'LIM', '2027-04-10T08:00', 20 * 60)]],
      [slcLimLater, [nonstop(800, 'SLC', 'LIM', '2027-04-11T08:00', 13 * 60)]], // the route's fastest is another date
    ];
    const [t] = build(results, [slcLim, slcLimLater], params({ buddyPass: false }));
    expect(t).toMatchObject({ perPerson: 700, durationMin: 20 * 60, hiddenCheaper: { perPerson: 500, durationMin: 54 * 60 } });

    const [all] = build(results, [slcLim, slcLimLater], params({ buddyPass: false, hideSlow: false }));
    expect(all).toMatchObject({ perPerson: 500, hiddenCheaper: null });
  });

  it('dates each trip by the oldest fetch it rests on, Southwest schedules included', () => {
    const fetched = new Map([
      [lookupKey(slcMan), 5000],
      [lookupKey(denMan), 4000],
      [lookupKey(outSame), 1500],
      [lookupKey(outBefore), 1000], // not used: the same-day flight makes it
      [lookupKey(backSame), 2000],
    ]);
    const resultsFor = () =>
      new Map<string, FareOption[]>([
        [lookupKey(slcMan), [nonstop(1400, 'SLC', 'MAN', '2027-04-10T09:00')]],
        [lookupKey(denMan), [delta]],
        [lookupKey(outSame), [southwest('SLC', 'DEN', '2027-04-10T07:00', '2027-04-10T08:30')]],
        [lookupKey(outBefore), [southwest('SLC', 'DEN', '2027-04-09T07:00', '2027-04-09T08:30')]],
        [lookupKey(backSame), [southwest('DEN', 'SLC', '2027-04-20T18:00', '2027-04-20T19:30')]],
      ]);
    const trips = buildItineraries(p, ALL, resultsFor(), fetched);
    expect(trips.find((t) => t.kind === 'cash')!.fetchedAt).toBe(5000);
    expect(trips.find((t) => t.kind === 'buddy')!.fetchedAt).toBe(1500);

    // And when the schedule home is the oldest.
    fetched.set(lookupKey(backSame), 900);
    const again = buildItineraries(p, ALL, resultsFor(), fetched);
    expect(again.find((t) => t.kind === 'buddy')!.fetchedAt).toBe(900);
  });

  describe('standby risk', () => {
    const back: [Lookup, FareOption[]] = [backSame, [southwest('DEN', 'SLC', '2027-04-20T18:00', '2027-04-20T19:30')]];
    const outFlights = (...times: [string, string][]) =>
      [outSame, times.map(([dep, arr]) => southwest('SLC', 'DEN', `2027-04-10T${dep}`, `2027-04-10T${arr}`))] as [Lookup, FareOption[]];
    const out = (...times: [string, string][]) => build([[denMan, [delta]], outFlights(...times), back])[0]!.buddy!.out;

    it('is safe with two later flights to fall back on', () => {
      expect(out(['06:00', '07:30'], ['08:00', '09:30'], ['10:00', '11:30'])).toMatchObject({ backups: 2, risk: 'safe' });
    });

    it('is risky when the suggested flight is the last one that connects', () => {
      expect(out(['11:30', '13:00'])).toMatchObject({ backups: 0, risk: 'risky' });
    });

    it('counts a later flight as a fallback only if it too lands the hour before', () => {
      expect(out(['06:00', '07:30'], ['13:30', '15:00'])).toMatchObject({ backups: 1, risk: 'tight' }); // lands 1h before
      expect(out(['06:00', '07:30'], ['13:31', '15:01'])).toMatchObject({ backups: 0, risk: 'risky' }); // 59 min
    });

    it('uses the time at the hub the search asked for, both ways', () => {
      const slow = { ...p, hubBufferMin: 180 };
      const denHome = returnLookup(denMan, delta.segments);
      const landed = opt(600, [seg('MAN', 'DEN', '2027-04-20T08:00', '2027-04-20T12:00', 600)]);
      const home = [southwest('DEN', 'SLC', '2027-04-20T14:59', '2027-04-20T16:30'), southwest('DEN', 'SLC', '2027-04-20T15:00', '2027-04-20T16:30')];
      const [t] = build([[denMan, [delta]], outFlights(['11:30', '13:00'], ['11:31', '13:01']), [backSame, home], [denHome, [landed]]], [...ALL, denHome], slow);
      expect(t!.buddy!.out).toMatchObject({ backups: 0, risk: 'risky' }); // only the 13:00 landing leaves 3h
      expect(t!.buddy!.out.suggested!.arr).toBe('2027-04-10T13:00');
      expect(t!.buddy!.back!.suggested!.dep).toBe('2027-04-20T15:00'); // 2h59 after landing is too soon
    });

    it('prices a backup seat at the cheapest Southwest fare that day', () => {
      const cheap = southwest('SLC', 'DEN', '2027-04-10T09:00', '2027-04-10T10:30');
      cheap.price = 59;
      const [t] = build([[denMan, [delta]], [outSame, [southwest('SLC', 'DEN', '2027-04-10T06:00', '2027-04-10T07:30'), cheap]], back]);
      expect(t!.buddy!.out.backupPrice).toBe(59);
    });

    it('rates the trip home by how many flights fly that day, since the return time is unknown', () => {
      const home = (n: number) => [backSame, Array.from({ length: n }, (_, i) => southwest('DEN', 'SLC', `2027-04-20T1${i}:00`, `2027-04-20T1${i}:59`))] as [Lookup, FareOption[]];
      const rate = (n: number) => build([[denMan, [delta]], outFlights(['06:00', '07:30']), home(n)])[0]!.buddy!.back;
      expect(rate(2)).toMatchObject({ risk: 'tight', backups: null });
      expect(rate(3)).toMatchObject({ risk: 'safe' });
    });
  });

  describe('the flights home', () => {
    const denHome = returnLookup(denMan, delta.segments);
    const landing = (arr: string) => opt(600, [seg('MAN', 'DEN', '2027-04-20T08:00', arr, 600)]);
    const out: [Lookup, FareOption[]] = [outSame, [southwest('SLC', 'DEN', '2027-04-10T07:00', '2027-04-10T08:30')]];
    const swHome = (date: string, ...deps: string[]) => deps.map((d) => southwest('DEN', 'SLC', `${date}T${d}`, `${date}T${d.slice(0, 2)}:59`));
    const buddyTrip = (home: FareOption[], back: FareOption[] = swHome('2027-04-20', '18:00'), after: FareOption[] = []) =>
      build([[denMan, [delta]], out, [backSame, back], [backAfter, after], [denHome, home]], [...ALL, denHome]).find((t) => t.kind === 'buddy');

    it('are the option priced like the outbound, else the cheapest', () => {
      const cheap = opt(1, [seg('MAN', 'DEN', '2027-04-20T09:00', '2027-04-20T12:00', 600)]);
      expect(buddyTrip([cheap, landing('2027-04-20T12:30')])!.returnSegments![0]!.arr).toBe('2027-04-20T12:30');
      expect(buddyTrip([cheap])!.returnSegments![0]!.arr).toBe('2027-04-20T12:00');
    });

    it('are null until fetched, and never become a trip of their own', () => {
      const [t] = build([[slcMan, [nonstop(1400, 'SLC', 'MAN', '2027-04-10T09:00')]]], [slcMan, returnLookup(slcMan, delta.segments)]);
      expect(t!.returnSegments).toBeNull();
      expect(build([[denHome, [landing('2027-04-20T12:00')]]], [denHome])).toEqual([]);
    });

    it('set the standby home: the first flight an hour after landing, with the later ones as fallbacks', () => {
      const t = buddyTrip([landing('2027-04-20T12:00')], [...swHome('2027-04-20', '13:00', '18:00'), southwest('DEN', 'SLC', '2027-04-20T12:59', '2027-04-20T14:00')])!;
      expect(t.buddy!.back).toMatchObject({ date: '2027-04-20', offDay: false, backups: 1, risk: 'tight' });
      expect(t.buddy!.back!.suggested!.dep).toBe('2027-04-20T13:00'); // 12:59 is a minute too soon
    });

    it('rate it risky when nothing later goes home that day', () => {
      expect(buddyTrip([landing('2027-04-20T12:00')], swHome('2027-04-20', '15:00'))!.buddy!.back).toMatchObject({ backups: 0, risk: 'risky' });
    });

    it('send you home the next day when the last flight leaves too soon after landing', () => {
      const t = buddyTrip([landing('2027-04-20T17:01')], swHome('2027-04-20', '18:00'), swHome('2027-04-21', '07:00', '12:00'))!;
      expect(t.buddy!.back).toMatchObject({ date: '2027-04-21', offDay: true, backups: 1, risk: 'safe' });
      expect(t.buddy!.back!.suggested!.dep).toBe('2027-04-21T07:00');
    });

    it('use the next day\'s schedule when the flight home lands after midnight', () => {
      const t = buddyTrip([landing('2027-04-21T01:00')], swHome('2027-04-20', '18:00'), swHome('2027-04-21', '07:00'))!;
      expect(t.buddy!.back).toMatchObject({ date: '2027-04-21', offDay: false, risk: 'risky' });
    });

    it('drop the buddy trip when no standby home is possible on either day', () => {
      expect(buddyTrip([landing('2027-04-20T17:01')], swHome('2027-04-20', '18:00'), [])).toBeUndefined();
    });
  });

  it('falls back to the day before when no same-day standby leaves the buffer', () => {
    const [t] = build([
      [denMan, [delta]],
      [outSame, [southwest('SLC', 'DEN', '2027-04-10T13:31', '2027-04-10T15:01')]], // 59 min before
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
