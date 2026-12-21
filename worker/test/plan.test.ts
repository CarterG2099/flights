import { describe, expect, it } from 'vitest';
import { MAX_PAIRS_PER_ROUTE } from '../src/config';
import { activeHubs, afterScouting, cashLookup, isFare, lookupKey, phase0, phase1, phase2, placements, returnLookup, routes, scouts, southwestLookup, southwestMightFly } from '../src/plan';
import type { FareOption, Lookup, SearchParams } from '../src/types';
import { exact, nonstop, params, seg, southwest } from './fixtures';

const TODAY = '2027-01-01';
const APR10 = { depart: '2027-04-10', ret: '2027-04-20' };

describe('keys and routes', () => {
  it('gives different keys to lookups that differ only in airline or stops', () => {
    const a = cashLookup(params(), 'DEN', 'MAN', APR10);
    expect(lookupKey(a)).not.toBe(lookupKey({ ...a, airline: 'WN' }));
    expect(lookupKey(a)).not.toBe(lookupKey({ ...a, maxStops: 0 }));
    expect(lookupKey(a)).toBe('rt|DEN|MAN|2027-04-10|2027-04-20|any|');
  });

  it('uses no hubs when buddy passes are off, and never home as a hub', () => {
    expect(activeHubs(params({ buddyPass: false }))).toEqual([]);
    expect(activeHubs(params({ hubs: ['SLC', 'DEN'] }))).toEqual(['DEN']);
  });

  it('pairs every origin and hub with every destination, but never a city with itself', () => {
    const rs = routes(params({ origins: ['SLC', 'BOI'], destinations: ['MAN', 'DEN'] })).map((r) => `${r.from}>${r.to}`);
    expect(rs.sort()).toEqual(['BOI>DEN', 'BOI>MAN', 'DEN>MAN', 'SLC>DEN', 'SLC>MAN']);
  });
});

describe('phase1', () => {
  it('checks every route on the exact dates', () => {
    const ls = phase1(params({ origins: ['SLC', 'BOI'], destinations: ['MAN', 'LHR'] }), TODAY);
    expect(ls.map((l) => `${l.from}>${l.to}`).sort()).toEqual(['BOI>LHR', 'BOI>MAN', 'DEN>LHR', 'DEN>MAN', 'SLC>LHR', 'SLC>MAN']);
    expect(new Set(ls.map((l) => `${l.date}/${l.ret}`))).toEqual(new Set(['2027-04-10/2027-04-20']));
  });

  it('samples three date pairs spread across flexible dates, including the exact ones', () => {
    const ls = phase1(params({ leave: exact('2027-04-10', 2) }), TODAY).filter((l) => l.from === 'SLC');
    expect(ls.map((l) => l.date)).toEqual(['2027-04-08', '2027-04-10', '2027-04-12']);
  });

  it('samples just one pair per route when a search has too many routes for three', () => {
    // 1,000 destinations × (home + DEN) = 2,000 routes, over the 1,500 sampling budget.
    const destinations = Array.from({ length: 1000 }, (_, i) => `Q${String.fromCharCode(65 + Math.floor(i / 26) % 26)}${String.fromCharCode(65 + (i % 26))}`);
    const p = params({ destinations: [...new Set(destinations)], leave: exact('2027-04-10', 1), ret: exact('2027-04-20', 1) });
    const ls = phase1(p, TODAY);
    expect(ls).toHaveLength(routes(p).length);
    expect(new Set(ls.map((l) => `${l.date}/${l.ret}`))).toEqual(new Set(['2027-04-10/2027-04-20']));
  });

  it('plans nothing when every leave date is gone', () => {
    expect(phase1(params({ leave: exact('2026-12-31'), ret: exact('2027-01-05') }), TODAY)).toEqual([]);
  });

  it('plans one-way lookups without a return date', () => {
    expect(phase1(params({ tripType: 'ow', ret: null }), TODAY)[0]!.ret).toBeNull();
  });
});

describe('the flights-home lookup', () => {
  const p = params();
  const l = cashLookup(p, 'SLC', 'LIM', APR10);
  const outbound = [seg('SLC', 'LAX', '2027-04-10T09:40', '2027-04-10T10:40', 120, 'DL', '835'), seg('LAX', 'LIM', '2027-04-10T22:15', '2027-04-11T08:00', 480, 'LA', '2483')];

  it('names the outbound it follows, and gets its own key for each outbound', () => {
    const back = returnLookup(l, outbound);
    expect(back).toMatchObject({ kind: 'back', from: 'SLC', to: 'LIM', date: '2027-04-10', ret: '2027-04-20', via: 'DL835 LA2483' });
    expect(lookupKey(back)).not.toBe(lookupKey(returnLookup(l, outbound.slice(0, 1))));
    expect(lookupKey(back)).not.toBe(lookupKey(l));
  });

  it('is not a fare lookup, and neither is a Southwest schedule', () => {
    expect(isFare(l)).toBe(true);
    expect(isFare(returnLookup(l, outbound))).toBe(false);
    expect(isFare(southwestLookup(params(), 'SLC', 'DEN', '2027-04-10'))).toBe(false);
  });

  it('leaves other lookups\' keys as they were, so saved fares still match', () => {
    expect(lookupKey(l)).toBe('rt|SLC|LIM|2027-04-10|2027-04-20|any|');
  });
});

describe('scouting', () => {
  const eight = ['DEN', 'LAX', 'LAS', 'PHX', 'SFO', 'SEA', 'ORD', 'ATL'];
  const big = params({ hubs: eight, destinations: ['LIM', 'BAQ', 'UIO'] });

  it('only happens when a search starts from more than two airports', () => {
    expect(scouts(params({ hubs: ['DEN'] }))).toBeNull(); // SLC and DEN
    expect(scouts(params({ buddyPass: false, origins: ['SLC', 'BOI'] }))).toBeNull();
    expect(scouts(params({ hubs: ['DEN', 'PHX'] }))).not.toBeNull();
  });

  it('uses your own airport and the hub with the most flights abroad', () => {
    expect(scouts(big)).toEqual(['SLC', 'LAX']);
    expect(scouts(params({ hubs: ['PHX', 'DEN', 'LAS'] }))).toEqual(['SLC', 'DEN']);
  });

  it('uses two hubs for a buddy-pass search with no airport of its own', () => {
    expect(scouts(params({ origins: [], hubs: eight }))).toEqual(['LAX', 'DEN']);
  });

  it('prices every destination from the scouts on the first pass\'s dates', () => {
    const ls = phase0(big, TODAY);
    expect(new Set(ls.map((l) => l.from))).toEqual(new Set(['SLC', 'LAX']));
    expect(ls.map(lookupKey)).toEqual(phase1(big, TODAY).filter((l) => ['SLC', 'LAX'].includes(l.from)).map(lookupKey));
  });

  it('then checks every other airport only for places the scouts found fares to', () => {
    const done = phase0(big, TODAY);
    const results = new Map<string, FareOption[]>();
    for (const l of done) results.set(lookupKey(l), l.to === 'LIM' && l.from === 'LAX' ? [nonstop(500, l.from, l.to, `${l.date}T12:00`)] : []);
    const next = afterScouting(big, done, results, TODAY);
    expect(new Set(next.map((l) => l.to))).toEqual(new Set(['LIM']));
    // SLC>LIM was already asked while scouting.
    expect(next.map((l) => l.from).sort()).toEqual(['ATL', 'DEN', 'LAS', 'ORD', 'PHX', 'SEA', 'SFO']);
  });

  it('keeps a place no scout could check, since a failed lookup is not "no flights"', () => {
    const done = phase0(big, TODAY);
    const dests = [...new Set(done.map((l) => l.to))];
    expect(dests.length).toBeGreaterThan(1);
    const [blocked, ...rest] = dests;
    const results = new Map<string, FareOption[]>();
    // Every scout of `blocked` failed, so it has no answer at all; the rest answered "no flights".
    for (const l of done) if (l.to !== blocked) results.set(lookupKey(l), []);
    expect(new Set(afterScouting(big, done, results, TODAY).map((l) => l.to))).toEqual(new Set([blocked]));
    // One scout answering "no flights" and the other failing still leaves it unknown.
    const one = done.find((l) => l.to === blocked)!;
    results.set(lookupKey(one), []);
    expect(new Set(afterScouting(big, done, results, TODAY).map((l) => l.to))).toEqual(new Set([blocked]));
    expect(rest.length).toBeGreaterThan(0);
  });
});

describe('phase2', () => {
  /** Runs phase1 and prices each route; `byDate` overrides a single route on a single leave date. */
  function firstPass(p: SearchParams, prices: Record<string, number>, byDate: Record<string, number> = {}) {
    const done = phase1(p, TODAY);
    const results = new Map<string, FareOption[]>();
    for (const l of done) {
      const price = byDate[`${l.from}>${l.to}@${l.date}`] ?? prices[`${l.from}>${l.to}`];
      if (price !== undefined) results.set(lookupKey(l), [nonstop(price, l.from, l.to, `${l.date}T12:00`)]);
    }
    return { done, results };
  }
  const run = (p: SearchParams, prices: Record<string, number>, byDate?: Record<string, number>): Lookup[] => {
    const { done, results } = firstPass(p, prices, byDate);
    return phase2(p, done, results, TODAY);
  };
  const flexible = { leave: exact('2027-04-10', 2) };
  const seven = ['A01', 'A02', 'A03', 'A04', 'A05', 'A06', 'A07'];

  it('refines only the five cheapest routes, plus the cheapest from each of your own airports', () => {
    const p = params({ ...flexible, buddyPass: false, destinations: seven });
    const ls = run(p, { 'SLC>A01': 100, 'SLC>A02': 200, 'SLC>A03': 300, 'SLC>A04': 400, 'SLC>A05': 500, 'SLC>A06': 600, 'SLC>A07': 700 });
    expect([...new Set(ls.map((l) => l.to))].sort()).toEqual(['A01', 'A02', 'A03', 'A04', 'A05']);
  });

  it('ranks a route by its cheapest sample, not just the exact dates', () => {
    const p = params({ ...flexible, buddyPass: false, destinations: seven });
    const prices = { 'SLC>A01': 100, 'SLC>A02': 200, 'SLC>A03': 300, 'SLC>A04': 400, 'SLC>A05': 500, 'SLC>A06': 600, 'SLC>A07': 700 };
    const ls = run(p, prices, { 'SLC>A07@2027-04-12': 50 });
    expect(new Set(ls.map((l) => l.to)).has('A07')).toBe(true);
    expect(new Set(ls.map((l) => l.to)).has('A05')).toBe(false);
  });

  it('ranks routes by the trips the results will show, not by a hidden slow one', () => {
    const p = params({ ...flexible, buddyPass: false, destinations: seven });
    const done = phase1(p, TODAY);
    const results = new Map<string, FareOption[]>();
    const prices: Record<string, number> = { A01: 100, A02: 200, A03: 300, A04: 400, A05: 500, A06: 600, A07: 700 };
    for (const l of done) {
      const options = [nonstop(prices[l.to]!, l.from, l.to, `${l.date}T12:00`, 600)];
      // A07's cheapest is a 30-hour slog; its real best is 700.
      if (l.to === 'A07') options.push(nonstop(50, l.from, l.to, `${l.date}T12:00`, 30 * 60));
      results.set(lookupKey(l), options);
    }
    const chosen = (q: typeof p) => new Set(phase2(q, done, results, TODAY).map((l) => l.to));
    expect(chosen(p).has('A07')).toBe(false);
    expect(chosen({ ...p, hideSlow: false }).has('A07')).toBe(true);
  });

  it('keeps the home route in the refine set even when hubs are all cheaper', () => {
    const p = params({ ...flexible, hubs: ['DEN', 'LAX', 'LAS', 'PHX', 'SFO'] });
    const ls = run(p, { 'DEN>MAN': 100, 'LAX>MAN': 110, 'LAS>MAN': 120, 'PHX>MAN': 130, 'SFO>MAN': 140, 'SLC>MAN': 900 });
    expect(ls.some((l) => l.from === 'SLC' && l.airline === null)).toBe(true);
  });

  it('tries the dates the samples skipped, and the Southwest schedule around every date for a hub route', () => {
    const p = params(flexible);
    const keys = new Set(run(p, { 'DEN>MAN': 500, 'SLC>MAN': 900 }).map(lookupKey));
    const at = (depart: string) => lookupKey(cashLookup(p, 'DEN', 'MAN', { depart, ret: '2027-04-20' }));
    // Phase 1 sampled the 8th, 10th, and 12th; phase 2 fills in the rest without repeating those.
    expect(keys.has(at('2027-04-09'))).toBe(true);
    expect(keys.has(at('2027-04-11'))).toBe(true);
    expect(keys.has(at('2027-04-10'))).toBe(false);
    // Standby out: each leave date and the day before. Standby home: the return date and the day after.
    for (const d of ['2027-04-07', '2027-04-08', '2027-04-10', '2027-04-12']) expect(keys.has(lookupKey(southwestLookup(p, 'SLC', 'DEN', d)))).toBe(true);
    expect(keys.has(lookupKey(southwestLookup(p, 'DEN', 'SLC', '2027-04-20')))).toBe(true);
    expect(keys.has(lookupKey(southwestLookup(p, 'DEN', 'SLC', '2027-04-21')))).toBe(true);
  });

  it('caps each route at 30 date pairs, spread across the whole window', () => {
    const p = params({
      buddyPass: false,
      leave: { mode: 'range', start: '2027-03-01', end: '2027-05-31', weekdays: [] },
      ret: { mode: 'range', start: '2027-03-01', end: '2027-06-30', weekdays: [] },
      minNights: 5,
      maxNights: 8,
    });
    const { done, results } = firstPass(p, { 'SLC>MAN': 900 });
    const later = phase2(p, done, results, TODAY);
    const all = [...done, ...later].filter((l) => l.airline === null);
    expect(all.length).toBeLessThanOrEqual(MAX_PAIRS_PER_ROUTE + done.length);
    expect(later.length).toBeGreaterThan(20);
    const departs = all.map((l) => l.date).sort();
    expect(departs[0]! < '2027-03-10').toBe(true);
    expect(departs[departs.length - 1]! > '2027-05-20').toBe(true);
  });

  it('never fetches again what the first pass already has', () => {
    const p = params(flexible);
    const { done, results } = firstPass(p, { 'DEN>MAN': 500, 'SLC>MAN': 900 });
    const again = new Set(done.map(lookupKey));
    expect(phase2(p, done, results, TODAY).some((l) => again.has(lookupKey(l)))).toBe(false);
  });

  it('never asks for Southwest flights for a route that starts at home', () => {
    expect(run(params(flexible), { 'SLC>MAN': 900 }).some((l) => l.airline === 'WN')).toBe(false);
  });

  it('has nothing to do with exact dates and no buddy routes', () => {
    expect(run(params({ buddyPass: false }), { 'SLC>MAN': 900 })).toEqual([]);
  });

  it('drops dates before today', () => {
    const p = params({ leave: exact('2027-01-02', 2) });
    const ls = run(p, { 'DEN>MAN': 500 });
    expect(ls.every((l) => l.date >= TODAY)).toBe(true);
    expect(ls.length).toBeGreaterThan(0);
  });

  it('ignores routes whose only fares break the limits', () => {
    expect(run(params({ ...flexible, maxHours: 5 }), { 'DEN>MAN': 500 })).toEqual([]);
  });
});

describe('where standby can go', () => {
  const georgia = (standby: SearchParams['standby'], over: Partial<SearchParams> = {}) =>
    params({ destinations: ['SAV', 'MAN'], hubs: ['ATL', 'DEN'], standby, leave: exact('2027-04-10', 2), ...over });
  const show = (ls: Lookup[]) => ls.map((l) => `${l.airline ?? 'cash'} ${l.from}>${l.to}@${l.date}`);

  it('tries every placement unless the search picked some, only with a buddy pass, and only the whole way when nonstop', () => {
    expect([...placements(params({ standby: undefined }))]).toEqual(['first', 'middle', 'last', 'whole']);
    expect([...placements(params({ standby: ['last'] }))]).toEqual(['last']);
    expect([...placements(params({ standby: undefined, maxStops: 0 }))]).toEqual(['whole']);
    expect([...placements(params({ standby: undefined, buddyPass: false }))]).toEqual([]);
  });

  it('asks Southwest for flights with as many stops as the search allows', () => {
    expect(southwestLookup(params({ maxStops: 1 }), 'SLC', 'SAV', '2027-04-10')).toMatchObject({ airline: 'WN', maxStops: 1, kind: 'ow' });
    expect(southwestLookup(params(), 'SLC', 'SAV', '2027-04-10').maxStops).toBeNull();
  });

  it('knows Southwest flies North America, the Caribbean and Hawaii, and not Europe', () => {
    expect(['SAV', 'CUN', 'NAS', 'HNL', 'ZZZ'].map(southwestMightFly)).toEqual([true, true, true, true, true]);
    expect(['MAN', 'NRT'].map(southwestMightFly)).toEqual([false, false]);
  });

  it('prices tickets to the hubs for a standby after them, and asks Southwest from home to each place it might fly', () => {
    const ls = show(phase1(georgia(['last']), TODAY));
    // The first pass samples the 8th, 10th and 12th.
    expect(ls).toEqual(expect.arrayContaining(['cash SLC>ATL@2027-04-10', 'cash SLC>DEN@2027-04-10', 'WN SLC>SAV@2027-04-08', 'WN SLC>SAV@2027-04-10', 'WN SLC>SAV@2027-04-12']));
    expect(ls.some((l) => l.startsWith('WN SLC>MAN'))).toBe(false);
    // With standby last only, hubs are where tickets go, not where they leave from.
    expect(ls.some((l) => l.startsWith('cash ATL>') || l.startsWith('cash DEN>'))).toBe(false);
  });

  it('asks nothing new when standby only goes first', () => {
    const ls = show(phase1(georgia(['first']), TODAY));
    expect(ls.some((l) => l.startsWith('WN'))).toBe(false);
    expect(ls.some((l) => l === 'cash SLC>ATL@2027-04-10')).toBe(false);
  });

  /** The first pass, with Southwest flying from home to SAV and nowhere else, and tickets priced by route. */
  function after(p: SearchParams, prices: Record<string, number>) {
    const done = phase1(p, TODAY);
    const results = new Map<string, FareOption[]>();
    for (const l of done) {
      if (l.airline === 'WN') results.set(lookupKey(l), l.to === 'SAV' ? [southwest(l.from, l.to, `${l.date}T07:00`, `${l.date}T12:00`)] : []);
      else if (prices[`${l.from}>${l.to}`] !== undefined) results.set(lookupKey(l), [nonstop(prices[`${l.from}>${l.to}`]!, l.from, l.to, `${l.date}T09:00`)]);
    }
    return show(phase2(p, done, results, TODAY));
  }

  it('looks up the whole way there and back on every date pair, where Southwest flies', () => {
    const ls = after(georgia(['whole'], { destinations: ['SAV', 'CUN'] }), { 'SLC>SAV': 400 });
    // The first pass already asked about the 8th, 10th and 12th going out.
    expect(ls.filter((l) => l.startsWith('WN')).sort()).toEqual(['WN SAV>SLC@2027-04-20', 'WN SLC>SAV@2027-04-09', 'WN SLC>SAV@2027-04-11']);
    const wide = georgia(['whole'], { destinations: ['SAV', 'CUN'], ret: { mode: 'range', start: '2027-04-19', end: '2027-04-20', weekdays: [] } });
    const more = after(wide, {});
    expect(more).toEqual(expect.arrayContaining(['WN SAV>SLC@2027-04-19', 'WN SAV>SLC@2027-04-20']));
    expect(more.some((l) => l.includes('CUN'))).toBe(false); // Southwest had nothing there from home
  });

  it('looks up a ticket to the hub and Southwest on from it, the day of and after, and home the day of and before', () => {
    const ls = after(georgia(['last']), { 'SLC>ATL': 150, 'SLC>DEN': 120 });
    expect(ls).toEqual(expect.arrayContaining([
      'cash SLC>ATL@2027-04-09', 'WN ATL>SAV@2027-04-10', 'WN ATL>SAV@2027-04-11', 'WN SAV>ATL@2027-04-20', 'WN SAV>ATL@2027-04-19',
      'cash SLC>DEN@2027-04-09', 'WN DEN>SAV@2027-04-10',
      'WN ATL>SAV@2027-04-13', // the day after the last leave date, in case the ticket lands too late
    ]));
    expect(ls.some((l) => l.includes('>MAN'))).toBe(false); // Southwest doesn't fly to Manchester
  });

  it('looks up both tickets and the Southwest between them for a standby in the middle', () => {
    const ls = after(georgia(['middle'], { destinations: ['MAN'] }), { 'SLC>DEN': 100, 'ATL>MAN': 500, 'DEN>MAN': 900 });
    expect(ls).toEqual(expect.arrayContaining(['cash SLC>DEN@2027-04-09', 'cash ATL>MAN@2027-04-09', 'WN DEN>ATL@2027-04-09', 'WN ATL>DEN@2027-04-20']));
    expect(ls.some((l) => l.startsWith('WN DEN>DEN') || l.startsWith('WN SLC>'))).toBe(false);
  });
});

