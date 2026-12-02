import { describe, expect, it } from 'vitest';
import { REGIONS } from '../src/config';
import { activeHubs, addDays, cashLookup, destinationsFor, lookupKey, phase1, phase2, southwestLookup } from '../src/plan';
import type { FareOption } from '../src/types';
import { nonstop, params } from './fixtures';

const TODAY = '2027-01-01';

describe('dates and keys', () => {
  it('adds days across month and year ends', () => {
    expect(addDays('2027-01-31', 1)).toBe('2027-02-01');
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
  });

  it('gives different keys to lookups that differ only in airline or stops', () => {
    const a = cashLookup(params(), 'DEN', 'MAN', '2027-04-10');
    expect(lookupKey(a)).not.toBe(lookupKey({ ...a, airline: 'WN' }));
    expect(lookupKey(a)).not.toBe(lookupKey({ ...a, maxStops: 0 }));
    expect(lookupKey(a)).toBe('rt|DEN|MAN|2027-04-10|2027-04-20|any|');
  });
});

describe('destinations and hubs', () => {
  it('merges airports and regions without duplicates', () => {
    const d = destinationsFor(params({ destinations: ['man', 'LHR'], regions: ['europe'] }));
    expect(d.filter((x) => x === 'LHR')).toHaveLength(1);
    expect(d).toContain('MAN');
    expect(d).toHaveLength(REGIONS.europe!.airports.length);
  });

  it('expands anywhere to every region', () => {
    const all = Object.values(REGIONS).reduce((n, r) => n + r.airports.length, 0);
    expect(destinationsFor(params({ destinations: [], regions: ['anywhere'] }))).toHaveLength(all);
  });

  it('uses no hubs when buddy passes are off, and never home as a hub', () => {
    expect(activeHubs(params({ buddyPass: false }))).toEqual([]);
    expect(activeHubs(params({ hubs: ['SLC', 'DEN'] }))).toEqual(['DEN']);
  });
});

describe('phase1', () => {
  it('checks every origin and hub against every destination on the exact date', () => {
    const ls = phase1(params({ origins: ['SLC', 'BOI'], destinations: ['MAN', 'LHR'] }), TODAY);
    expect(ls.map((l) => `${l.from}>${l.to}`).sort()).toEqual(
      ['BOI>LHR', 'BOI>MAN', 'DEN>LHR', 'DEN>MAN', 'SLC>LHR', 'SLC>MAN'],
    );
    expect(new Set(ls.map((l) => l.date))).toEqual(new Set(['2027-04-10']));
    expect(ls[0]!.ret).toBe('2027-04-20');
  });

  it('skips a destination that is also the origin', () => {
    expect(phase1(params({ destinations: ['DEN', 'MAN'] }), TODAY).some((l) => l.from === 'DEN' && l.to === 'DEN')).toBe(false);
  });

  it('plans nothing for a date already gone', () => {
    expect(phase1(params({ departDate: '2026-12-31' }), TODAY)).toEqual([]);
  });

  it('plans one-way lookups without a return date', () => {
    expect(phase1(params({ tripType: 'ow' }), TODAY)[0]!.ret).toBeNull();
  });
});

describe('phase2', () => {
  function results(prices: Record<string, number>, p = params()): Map<string, FareOption[]> {
    const m = new Map<string, FareOption[]>();
    for (const [route, price] of Object.entries(prices)) {
      const [from, to] = route.split('>') as [string, string];
      m.set(lookupKey(cashLookup(p, from, to, p.departDate)), [nonstop(price, from, to, `${p.departDate}T12:00`)]);
    }
    return m;
  }

  it('refines only the five cheapest routes, plus the cheapest from each of your own airports', () => {
    const p = params({ buddyPass: false, flexDays: 1, origins: ['SLC'], destinations: ['A01', 'A02', 'A03', 'A04', 'A05', 'A06', 'A07'] });
    const r = results({ 'SLC>A01': 100, 'SLC>A02': 200, 'SLC>A03': 300, 'SLC>A04': 400, 'SLC>A05': 500, 'SLC>A06': 600, 'SLC>A07': 700 }, p);
    const routes = new Set(phase2(p, r, TODAY).map((l) => l.to));
    expect([...routes].sort()).toEqual(['A01', 'A02', 'A03', 'A04', 'A05']);
  });

  it('keeps the home route in the refine set even when hubs are all cheaper', () => {
    const p = params({ hubs: ['DEN', 'LAX', 'LAS', 'PHX', 'SFO'], flexDays: 1 });
    const r = results({ 'DEN>MAN': 100, 'LAX>MAN': 110, 'LAS>MAN': 120, 'PHX>MAN': 130, 'SFO>MAN': 140, 'SLC>MAN': 900 }, p);
    expect(phase2(p, r, TODAY).some((l) => l.from === 'SLC' && l.airline === null)).toBe(true);
  });

  it('tries each ±day and fetches the Southwest schedule around each one for a hub route', () => {
    const p = params({ flexDays: 1 });
    const r = results({ 'DEN>MAN': 500, 'SLC>MAN': 900 }, p);
    const keys = new Set(phase2(p, r, TODAY).map(lookupKey));
    // ±1 day on the paid flight, but not the date phase1 already has.
    expect(keys.has(lookupKey(cashLookup(p, 'DEN', 'MAN', '2027-04-09')))).toBe(true);
    expect(keys.has(lookupKey(cashLookup(p, 'DEN', 'MAN', '2027-04-11')))).toBe(true);
    expect(keys.has(lookupKey(cashLookup(p, 'DEN', 'MAN', '2027-04-10')))).toBe(false);
    // Standby out: same day and the day before. Standby home: same day and the day after.
    expect(keys.has(lookupKey(southwestLookup('SLC', 'DEN', '2027-04-10')))).toBe(true);
    expect(keys.has(lookupKey(southwestLookup('SLC', 'DEN', '2027-04-09')))).toBe(true);
    expect(keys.has(lookupKey(southwestLookup('DEN', 'SLC', '2027-04-20')))).toBe(true);
    expect(keys.has(lookupKey(southwestLookup('DEN', 'SLC', '2027-04-21')))).toBe(true);
  });

  it('never asks for Southwest flights for a route that starts at home', () => {
    const p = params();
    expect(phase2(p, results({ 'SLC>MAN': 900 }, p), TODAY).some((l) => l.airline === 'WN')).toBe(false);
  });

  it('has nothing to do with no flex days and no buddy routes', () => {
    const p = params({ buddyPass: false });
    expect(phase2(p, results({ 'SLC>MAN': 900 }, p), TODAY)).toEqual([]);
  });

  it('drops dates before today', () => {
    const p = params({ departDate: '2027-01-01', flexDays: 2 });
    const ls = phase2(p, results({ 'DEN>MAN': 500 }, p), TODAY);
    expect(ls.every((l) => l.date >= TODAY)).toBe(true);
    expect(ls.length).toBeGreaterThan(0);
  });

  it('ignores routes whose only fares break the limits', () => {
    const p = params({ maxHours: 5, flexDays: 1 });
    expect(phase2(p, results({ 'DEN>MAN': 500 }, p), TODAY)).toEqual([]);
  });
});
