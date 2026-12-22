import { describe, expect, it } from 'vitest';
import { buildItineraries, googleBookingUrl, googleFlightsUrl, upgradeTrip } from '../src/itinerary';
import { cashLookup, lookupKey, returnLookup, southwestLookup } from '../src/plan';
import type { FareOption, Itinerary, Lookup, SearchParams, StandbyPart } from '../src/types';
import { exact, nonstop, opt, params, seg, southwest } from './fixtures';

const p = params();
const sb = (t: Itinerary | undefined) => t!.parts.find((x) => x.kind === 'standby') as StandbyPart;
const slcMan = cashLookup(p, 'SLC', 'MAN', { depart: '2027-04-10', ret: '2027-04-20' });
const denMan = cashLookup(p, 'DEN', 'MAN', { depart: '2027-04-10', ret: '2027-04-20' });
const outSame = southwestLookup(p, 'SLC', 'DEN', '2027-04-10');
const outBefore = southwestLookup(p, 'SLC', 'DEN', '2027-04-09');
const backSame = southwestLookup(p, 'DEN', 'SLC', '2027-04-20');
const backAfter = southwestLookup(p, 'DEN', 'SLC', '2027-04-21');
const ALL = [slcMan, denMan, outSame, outBefore, backSame, backAfter];

function build(entries: [Lookup, FareOption[]][], lookups: Lookup[] = ALL, over = p) {
  return buildItineraries(over, lookups, new Map(entries.map(([l, o]) => [lookupKey(l), o])));
}

// Delta DEN->MAN leaves 16:00; a Southwest landing at 15:00 is exactly the default hour at the hub.
const delta = nonstop(600, 'DEN', 'MAN', '2027-04-10T16:00');

describe('buildItineraries', () => {
  it('prices a cash trip from home for every traveler', () => {
    const [t] = build([[slcMan, [nonstop(1400, 'SLC', 'MAN', '2027-04-10T09:00')]]]);
    expect(t).toMatchObject({ kind: 'cash', from: 'SLC', perPerson: 1400, total: 2800, placement: null });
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
    expect(sb(buddy).out).toMatchObject({ date: '2027-04-10', offDay: false, flights: 2, backups: 1, risk: 'tight', backupPrice: 99 });
    // The earliest, so the 11:30 is left if you're bumped.
    expect(sb(buddy).out.suggested![0]!.arr).toBe('2027-04-10T08:30');
    expect(sb(buddy).back).toMatchObject({ date: '2027-04-20', offDay: false, flights: 1 });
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
      params({ destinations: ['MAN', 'UIO', 'LIM'] }),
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
    const [t] = build(results, [slcLim, slcLimLater], params({ buddyPass: false, destinations: ['LIM'] }));
    expect(t).toMatchObject({ perPerson: 700, durationMin: 20 * 60, hiddenCheaper: { perPerson: 500, durationMin: 54 * 60 } });

    const [all] = build(results, [slcLim, slcLimLater], params({ buddyPass: false, hideSlow: false, destinations: ['LIM'] }));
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
    const out = (...times: [string, string][]) => sb(build([[denMan, [delta]], outFlights(...times), back])[0]).out;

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
      expect(sb(t).out).toMatchObject({ backups: 0, risk: 'risky' }); // only the 13:00 landing leaves 3h
      expect(sb(t).out.suggested![0]!.arr).toBe('2027-04-10T13:00');
      expect(sb(t).back!.suggested![0]!.dep).toBe('2027-04-20T15:00'); // 2h59 after landing is too soon
    });

    it('prices a backup seat at the cheapest Southwest fare that day', () => {
      const cheap = southwest('SLC', 'DEN', '2027-04-10T09:00', '2027-04-10T10:30');
      cheap.price = 59;
      const [t] = build([[denMan, [delta]], [outSame, [southwest('SLC', 'DEN', '2027-04-10T06:00', '2027-04-10T07:30'), cheap]], back]);
      expect(sb(t).out.backupPrice).toBe(59);
    });

    it('rates the trip home by how many flights fly that day, since the return time is unknown', () => {
      const home = (n: number) => [backSame, Array.from({ length: n }, (_, i) => southwest('DEN', 'SLC', `2027-04-20T1${i}:00`, `2027-04-20T1${i}:59`))] as [Lookup, FareOption[]];
      const rate = (n: number) => sb(build([[denMan, [delta]], outFlights(['06:00', '07:30']), home(n)])[0]).back;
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
      expect(sb(t).back).toMatchObject({ date: '2027-04-20', offDay: false, backups: 1, risk: 'tight' });
      expect(sb(t).back!.suggested![0]!.dep).toBe('2027-04-20T13:00'); // 12:59 is a minute too soon
    });

    it('rate it risky when nothing later goes home that day', () => {
      expect(sb(buddyTrip([landing('2027-04-20T12:00')], swHome('2027-04-20', '15:00'))).back).toMatchObject({ backups: 0, risk: 'risky' });
    });

    it('send you home the next day when the last flight leaves too soon after landing', () => {
      const t = buddyTrip([landing('2027-04-20T17:01')], swHome('2027-04-20', '18:00'), swHome('2027-04-21', '07:00', '12:00'))!;
      expect(sb(t).back).toMatchObject({ date: '2027-04-21', offDay: true, backups: 1, risk: 'safe' });
      expect(sb(t).back!.suggested![0]!.dep).toBe('2027-04-21T07:00');
    });

    it('use the next day\'s schedule when the flight home lands after midnight', () => {
      const t = buddyTrip([landing('2027-04-21T01:00')], swHome('2027-04-20', '18:00'), swHome('2027-04-21', '07:00'))!;
      expect(sb(t).back).toMatchObject({ date: '2027-04-21', offDay: false, risk: 'risky' });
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
    expect(sb(t).out).toMatchObject({ date: '2027-04-09', offDay: true });
    expect(sb(t).out.suggested![0]!.dep).toBe('2027-04-09T18:00');
  });

  it('comes home the day after when Southwest has nothing on the return date', () => {
    const [t] = build([
      [denMan, [delta]],
      [outBefore, [southwest('SLC', 'DEN', '2027-04-09T18:00', '2027-04-09T19:30')]],
      [backAfter, [southwest('DEN', 'SLC', '2027-04-21T08:00', '2027-04-21T09:30')]],
    ]);
    expect(sb(t).back).toMatchObject({ date: '2027-04-21', offDay: true });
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
    expect(sb(t).back).toBeNull();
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
      params({ destinations: ['MAN', 'LHR'] }),
    );
    expect(trips.map((t) => `${t.to}@${t.depart}`)).toEqual(['MAN@2027-04-11', 'LHR@2027-04-10']);
  });

  it('builds a Google Flights link a person can open', () => {
    expect(googleFlightsUrl(denMan)).toBe(
      'https://www.google.com/travel/flights?q=Flights%20from%20DEN%20to%20MAN%20on%202027-04-10%20through%202027-04-20',
    );
  });
});

describe("Google Flights' booking page for the exact flights", () => {
  const f9 = (from: string, to: string, dep: string, no: string) => seg(from, to, dep, dep, 60, 'F9', no);
  const pdxAtl: Lookup = { kind: 'rt', from: 'PDX', to: 'ATL', date: '2026-12-31', ret: '2027-01-03', maxStops: null, airline: null };
  const out = [f9('PDX', 'DEN', '2026-12-31T06:00', '4184'), f9('DEN', 'ATL', '2026-12-31T11:00', '1235')];
  const back = [f9('ATL', 'DEN', '2027-01-03T20:40', '2001'), f9('DEN', 'PDX', '2027-01-04T01:00', '77')];

  // Both links are what the scraper's flight library (fast_flights build_booking_tfs) makes for the same flights.
  it('encodes a round trip like Google does', () => {
    expect(googleBookingUrl(pdxAtl, out, back)).toBe(
      'https://www.google.com/travel/flights/booking?tfs=CBwQAhpiEgoyMDI2LTEyLTMxIiAKA1BEWBIKMjAyNi0xMi0zMRoDREVOKgJGOTIENDE4NCIgCgNERU4SCjIwMjYtMTItMzEaA0FUTCoCRjkyBDEyMzVqBwgBEgNQRFhyBwgBEgNBVEwaYBIKMjAyNy0wMS0wMyIgCgNBVEwSCjIwMjctMDEtMDMaA0RFTioCRjkyBDIwMDEiHgoDREVOEgoyMDI3LTAxLTA0GgNQRFgqAkY5MgI3N2oHCAESA0FUTHIHCAESA1BEWEABSAFwAYIBCwj___________8BmAEB&hl=en&curr=USD',
    );
  });

  it('encodes a one-way trip with a stop limit like Google does', () => {
    const seaAtl: Lookup = { kind: 'ow', from: 'SEA', to: 'ATL', date: '2026-12-31', ret: null, maxStops: 1, airline: null };
    expect(googleBookingUrl(seaAtl, [seg('SEA', 'ATL', '2026-12-31T08:00', '2026-12-31T16:00', 300, 'DL', '554')], null)).toBe(
      'https://www.google.com/travel/flights/booking?tfs=CBwQARo_EgoyMDI2LTEyLTMxIh8KA1NFQRIKMjAyNi0xMi0zMRoDQVRMKgJETDIDNTU0agcIARIDU0VBcgcIARIDQVRMQAFIAXABggECCAGYAQI&hl=en&curr=USD',
    );
  });

  it('has none until the flights home are known, or when a flight number is missing', () => {
    expect(googleBookingUrl(pdxAtl, out, null)).toBeNull();
    expect(googleBookingUrl(pdxAtl, [out[0]!, { ...out[1]!, flightNo: '' }], back)).toBeNull();
  });

  it('is where a ticket links once its flights home are known, and the search until then', () => {
    const delta = nonstop(1400, 'SLC', 'MAN', '2027-04-10T09:00');
    const home = returnLookup(slcMan, delta.segments);
    const cash = params({ buddyPass: false });
    const [before] = build([[slcMan, [delta]]], [slcMan, home], cash);
    expect(before!.googleUrl).toBe(googleFlightsUrl(slcMan));
    const [after] = build([[slcMan, [delta]], [home, [nonstop(1400, 'MAN', 'SLC', '2027-04-20T10:00')]]], [slcMan, home], cash);
    expect(after!.googleUrl).toBe(googleBookingUrl(slcMan, delta.segments, after!.returnSegments));
    expect(after!.googleUrl).toMatch(/^https:\/\/www\.google\.com\/travel\/flights\/booking\?tfs=/);
  });
});

describe('standby after a ticket, between two, or the whole way', () => {
  const D = '2027-04-10';
  const R = '2027-04-20';
  const go = (q: SearchParams, entries: [Lookup, FareOption[]][]) =>
    buildItineraries(q, entries.map(([l]) => l), new Map(entries.map(([l, o]) => [lookupKey(l), o])));
  const sw = (q: SearchParams, from: string, to: string, date: string) => southwestLookup(q, from, to, date);
  const route = (t: Itinerary) => t.parts.map((x) => `${x.kind} ${x.from}>${x.to}`);
  const georgia = (over: Partial<SearchParams> = {}) => params({ destinations: ['SAV'], hubs: ['ATL', 'DEN'], ...over });

  describe('last', () => {
    const q = georgia({ standby: ['last'] });
    const toAtl = cashLookup(q, 'SLC', 'ATL', { depart: D, ret: R });
    const lands10 = nonstop(300, 'SLC', 'ATL', `${D}T06:00`, 240);
    const onward: [Lookup, FareOption[]] = [
      sw(q, 'ATL', 'SAV', D),
      [southwest('ATL', 'SAV', `${D}T10:59`, `${D}T11:59`), southwest('ATL', 'SAV', `${D}T11:00`, `${D}T12:00`), southwest('ATL', 'SAV', `${D}T15:00`, `${D}T16:00`)],
    ];
    const back: [Lookup, FareOption[]] = [sw(q, 'SAV', 'ATL', R), [southwest('SAV', 'ATL', `${R}T09:00`, `${R}T10:00`), southwest('SAV', 'ATL', `${R}T12:30`, `${R}T13:30`)]];

    it('buys a ticket to the hub, then flies Southwest on once it has landed', () => {
      const [t, ...rest] = go(q, [[toAtl, [lands10]], onward, back]);
      expect(rest).toEqual([]); // a ticket to a hub is no trip by itself
      expect(t).toMatchObject({ kind: 'buddy', placement: 'last', from: 'SLC', to: 'SAV', perPerson: 300, total: 600, stops: 1 });
      expect(route(t!)).toEqual(['paid SLC>ATL', 'standby ATL>SAV']);
      expect(sb(t).out).toMatchObject({ date: D, offDay: false, backups: 1, risk: 'tight' });
      expect(sb(t).out.suggested![0]!.dep).toBe(`${D}T11:00`); // 10:59 is a minute short of the hour
      expect(t!.segments.map((x) => x.to)).toEqual(['ATL', 'SAV']);
      // Until the ticket's flight home is known, the standby home is matched by day.
      expect(sb(t).back).toMatchObject({ date: R, flights: 2, suggested: null });
      expect(t!.returnSegments).toBeNull();
    });

    it('makes no such trip unless the search picked a standby last', () => {
      expect(go({ ...q, standby: ['first', 'middle', 'whole'] }, [[toAtl, [lands10]], onward, back])).toEqual([]);
    });

    it('times the standby home to land the hour before the flight home leaves the hub', () => {
      const home = returnLookup(toAtl, lands10.segments);
      const [t] = go(q, [[toAtl, [lands10]], onward, back, [home, [nonstop(300, 'ATL', 'SLC', `${R}T14:00`, 240)]]]);
      expect(sb(t).back).toMatchObject({ date: R, backups: 0, risk: 'risky' });
      expect(sb(t).back!.suggested![0]!.dep).toBe(`${R}T09:00`); // the 12:30 lands 30 minutes before
      expect(t!.returnSegments!.map((x) => `${x.from}>${x.to}`)).toEqual(['SAV>ATL', 'ATL>SLC']);
    });

    it('goes on the next day when nothing that day leaves the hour after landing', () => {
      const late = nonstop(300, 'SLC', 'ATL', `${D}T12:00`, 240); // lands 16:00
      const nextDay: [Lookup, FareOption[]] = [sw(q, 'ATL', 'SAV', '2027-04-11'), [southwest('ATL', 'SAV', '2027-04-11T08:00', '2027-04-11T09:00')]];
      const [t] = go(q, [[toAtl, [late]], onward, nextDay, back]);
      expect(sb(t).out).toMatchObject({ date: '2027-04-11', offDay: true });
    });
  });

  describe('middle', () => {
    const q = params({ destinations: ['MAN'], hubs: ['DEN', 'ATL'], standby: ['middle'] });
    const toDen = cashLookup(q, 'SLC', 'DEN', { depart: D, ret: R });
    const atlMan = cashLookup(q, 'ATL', 'MAN', { depart: D, ret: R });
    const between: [Lookup, FareOption[]] = [
      sw(q, 'DEN', 'ATL', D),
      [southwest('DEN', 'ATL', `${D}T09:00`, `${D}T14:00`), southwest('DEN', 'ATL', `${D}T09:30`, `${D}T15:01`), southwest('DEN', 'ATL', `${D}T08:30`, `${D}T13:30`)],
    ];
    const home: [Lookup, FareOption[]] = [sw(q, 'ATL', 'DEN', R), [southwest('ATL', 'DEN', `${R}T18:00`, `${R}T19:30`)]];

    it('buys a ticket to one hub and one on from another, with Southwest standby between that fits both', () => {
      const trips = go(q, [
        [toDen, [nonstop(100, 'SLC', 'DEN', `${D}T06:00`, 120)]], // lands 8:00
        [atlMan, [nonstop(500, 'ATL', 'MAN', `${D}T16:00`)]],
        between,
        home,
      ]);
      const t = trips.find((x) => x.placement === 'middle')!;
      expect(t).toMatchObject({ from: 'SLC', to: 'MAN', perPerson: 600, total: 1200, stops: 2, hiddenCheaper: null });
      expect(route(t)).toEqual(['paid SLC>DEN', 'standby DEN>ATL', 'paid ATL>MAN']);
      // 8:30 leaves 30 minutes after landing; 9:30 lands 59 minutes before the 16:00.
      expect(sb(t).out).toMatchObject({ flights: 1, backups: 0, risk: 'risky' });
      expect(sb(t).out.suggested![0]!.dep).toBe(`${D}T09:00`);
      expect(sb(t).back).toMatchObject({ date: R, suggested: null });
      expect(t.airlines).toEqual(['Delta', 'Southwest']);
    });

    it('only pairs tickets on the same dates', () => {
      const atlManLater = cashLookup(q, 'ATL', 'MAN', { depart: '2027-04-11', ret: R });
      const trips = go(q, [[toDen, [nonstop(100, 'SLC', 'DEN', `${D}T06:00`, 120)]], [atlManLater, [nonstop(500, 'ATL', 'MAN', '2027-04-11T16:00')]], between, home]);
      expect(trips.filter((x) => x.placement === 'middle')).toEqual([]);
    });
  });

  describe('the whole way', () => {
    const q = georgia({ standby: ['whole'], destinations: ['SAV'] });
    const out = (date: string, n: number): [Lookup, FareOption[]] => [
      sw(q, 'SLC', 'SAV', date),
      Array.from({ length: n }, (_, i) => southwest('SLC', 'SAV', `${date}T0${6 + i}:00`, `${date}T1${2 + i}:00`)),
    ];
    const home: [Lookup, FareOption[]] = [sw(q, 'SAV', 'SLC', R), [southwest('SAV', 'SLC', `${R}T10:00`, `${R}T14:00`)]];

    it('is free, and saves what a ticket there would cost', () => {
      const cash = cashLookup(q, 'SLC', 'SAV', { depart: D, ret: R });
      const trips = go(q, [[cash, [nonstop(400, 'SLC', 'SAV', `${D}T09:00`)]], out(D, 2), home]);
      const [t] = trips;
      expect(t).toMatchObject({ kind: 'buddy', placement: 'whole', from: 'SLC', to: 'SAV', perPerson: 0, total: 0, savings: 800, airlines: ['Southwest'], depart: D, ret: R });
      expect(route(t!)).toEqual(['standby SLC>SAV']);
      expect(sb(t).out).toMatchObject({ flights: 2, backups: 1, risk: 'tight' });
      expect(t!.segments[0]!.dep).toBe(`${D}T06:00`);
      expect(t!.returnSegments![0]!.dep).toBe(`${R}T10:00`);
      expect(t!.googleUrl).toContain('SLC%20to%20SAV');
    });

    it('pairs days only within the nights asked for, and keeps the free day least likely to strand you', () => {
      const flex = { ...q, leave: exact(D, 1), minNights: 10 };
      // The 11th has the most flights, but it's only nine nights; the 10th beats the 9th on flights.
      const plenty: [Lookup, FareOption[]] = [home[0], ['10', '12', '14'].map((h) => southwest('SAV', 'SLC', `${R}T${h}:00`, `${R}T${h}:59`))];
      const all = [out('2027-04-09', 1), out(D, 3), out('2027-04-11', 4), plenty];
      expect(go(flex, all).map((t) => t.depart)).toEqual([D]);
      expect(go(flex, [out('2027-04-09', 1), out('2027-04-11', 4), plenty]).map((t) => t.depart)).toEqual(['2027-04-09']);
    });

    it('needs no flight home on a one-way trip', () => {
      const ow = { ...q, tripType: 'ow' as const, ret: null };
      const [t] = go(ow, [out(D, 1)]);
      expect(t).toMatchObject({ placement: 'whole', ret: null, returnSegments: null });
      expect(sb(t).back).toBeNull();
    });

    it('can connect on Southwest, as many times as the search allows', () => {
      const via = opt(120, [seg('SLC', 'DEN', `${D}T06:00`, `${D}T07:30`, 90, 'WN', '11'), seg('DEN', 'SAV', `${D}T09:00`, `${D}T14:00`, 180, 'WN', '22')], ['Southwest']);
      const entries: [Lookup, FareOption[]][] = [[sw(q, 'SLC', 'SAV', D), [via]], home];
      const [t] = go({ ...q, maxStops: 1 }, entries.map(([l, o]) => [southwestLookup({ maxStops: 1 }, l.from, l.to, l.date), o]));
      expect(t).toMatchObject({ stops: 1 });
      expect(sb(t).out.suggested!.map((x) => x.flightNo)).toEqual(['11', '22']);
      expect(go({ ...q, maxStops: 0 }, entries.map(([l, o]) => [southwestLookup({ maxStops: 0 }, l.from, l.to, l.date), o]))).toEqual([]);
    });
  });

  describe('stops', () => {
    const q = (maxStops: number | null) => params({ maxStops });
    const connecting = (from: string, to: string, date: string, dep: string) =>
      opt(99, [seg(from, 'LAS', `${date}T${dep}`, `${date}T${dep.slice(0, 2)}:59`, 60, 'WN', '1'), seg('LAS', to, `${date}T${dep.slice(0, 2)}:59`, `${date}T12:00`, 60, 'WN', '2')], ['Southwest']);

    it('count the change at the hub, so a standby first with a connection needs room for two', () => {
      const build2 = (n: number | null) => {
        const p2 = q(n);
        const den = cashLookup(p2, 'DEN', 'MAN', { depart: D, ret: R });
        return go(p2, [
          [den, [delta]],
          [sw(p2, 'SLC', 'DEN', D), [connecting('SLC', 'DEN', D, '08')]],
          [sw(p2, 'DEN', 'SLC', R), [southwest('DEN', 'SLC', `${R}T18:00`, `${R}T19:30`)]],
        ]).filter((t) => t.kind === 'buddy');
      };
      expect(build2(1)).toEqual([]);
      expect(build2(2).map((t) => t.stops)).toEqual([2]);
      expect(build2(null)).toHaveLength(1);
    });

    it('leave a nonstop-only search just the free trip the whole way', () => {
      const p0 = params({ maxStops: 0, standby: undefined, destinations: ['MAN'] });
      const den = cashLookup(p0, 'DEN', 'MAN', { depart: D, ret: R });
      const trips = go(p0, [
        [den, [delta]],
        [sw(p0, 'SLC', 'DEN', D), [southwest('SLC', 'DEN', `${D}T07:00`, `${D}T08:30`)]],
        [sw(p0, 'DEN', 'SLC', R), [southwest('DEN', 'SLC', `${R}T18:00`, `${R}T19:30`)]],
        [sw(p0, 'SLC', 'MAN', D), [southwest('SLC', 'MAN', `${D}T07:00`, `${D}T18:00`)]],
        [sw(p0, 'MAN', 'SLC', R), [southwest('MAN', 'SLC', `${R}T07:00`, `${R}T18:00`)]],
      ]);
      expect(trips.map((t) => t.placement)).toEqual(['whole']);
    });
  });

  it('tries only the places for standby the search picked', () => {
    const data: [Lookup, FareOption[]][] = [
      [denMan, [delta]],
      [outSame, [southwest('SLC', 'DEN', '2027-04-10T07:00', '2027-04-10T08:30')]],
      [backSame, [southwest('DEN', 'SLC', '2027-04-20T18:00', '2027-04-20T19:30')]],
    ];
    expect(go(params({ standby: ['first'] }), data).map((t) => t.placement)).toEqual(['first']);
    expect(go(params({ standby: ['whole', 'last'] }), data)).toEqual([]);
    expect(go(params({ standby: undefined }), data).map((t) => t.placement)).toEqual(['first']); // older searches try them all
  });
});

describe('upgradeTrip', () => {
  const ticket = [seg('DEN', 'MAN', '2027-04-10T16:00', '2027-04-11T07:00', 540)];
  const old = {
    kind: 'cash', from: 'DEN', to: 'MAN', depart: '2027-04-10', ret: '2027-04-20', perPerson: 600, total: 1200, airlines: ['Delta'], stops: 0, durationMin: 540,
    segments: ticket, returnSegments: null, savings: null, hiddenCheaper: null, fetchedAt: 5, googleUrl: 'https://g/x', buddy: null,
  };

  it('turns a ticket saved before trips had parts into a trip of one paid part', () => {
    const t = upgradeTrip(p, old as unknown as Itinerary);
    expect(t).toMatchObject({ kind: 'cash', placement: null, from: 'DEN', perPerson: 600 });
    expect(t.parts).toEqual([{ kind: 'paid', from: 'DEN', to: 'MAN', date: '2027-04-10', ret: '2027-04-20', perPerson: 600, airlines: ['Delta'], segments: ticket, returnSegments: null, googleUrl: 'https://g/x' }]);
    expect(t).not.toHaveProperty('buddy');
  });

  it('turns an old buddy-pass trip into standby from home first, with its flight as a list', () => {
    const wn = seg('SLC', 'DEN', '2027-04-10T07:00', '2027-04-10T08:30', 90, 'WN', '1');
    const leg = { date: '2027-04-10', flights: 1, offDay: false, suggested: wn, backups: 0, risk: 'risky', backupPrice: null };
    const t = upgradeTrip(p, { ...old, kind: 'buddy', buddy: { hub: 'DEN', out: leg, back: { ...leg, suggested: null } } } as unknown as Itinerary);
    expect(t).toMatchObject({ placement: 'first', from: 'SLC', to: 'MAN' });
    expect(t.parts.map((x) => `${x.kind} ${x.from}>${x.to}`)).toEqual(['standby SLC>DEN', 'paid DEN>MAN']);
    expect(sb(t).out.suggested).toEqual([wn]);
    expect(sb(t).back!.suggested).toBeNull();
  });

  it('leaves a trip that has parts alone', () => {
    const [t] = build([[slcMan, [nonstop(1400, 'SLC', 'MAN', '2027-04-10T09:00')]]]);
    expect(upgradeTrip(p, t!)).toBe(t);
  });
});
