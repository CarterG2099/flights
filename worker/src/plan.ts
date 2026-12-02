import { REFINE_TOP_ROUTES, SOUTHWEST } from './config';
import { addDays, datePairs, type DatePair, refinePairs, samplesPerRoute, spread } from './dates';
import { passes } from './fares';
import type { FareOption, Lookup, SearchParams } from './types';

export function lookupKey(l: Lookup): string {
  return [l.kind, l.from, l.to, l.date, l.ret ?? '', l.maxStops ?? 'any', l.airline ?? ''].join('|');
}

/** Hubs only count when buddy passes are on, and home is never its own hub. */
export function activeHubs(p: SearchParams): string[] {
  return p.buddyPass ? unique(p.hubs).filter((h) => h !== p.home) : [];
}

export function cashOrigins(p: SearchParams): string[] {
  return unique([...p.origins, ...activeHubs(p)]);
}

/** Every from→to the search prices, before dates. */
export function routes(p: SearchParams): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  for (const from of cashOrigins(p)) for (const to of p.destinations) if (from !== to) out.push({ from, to });
  return out;
}

export function cashLookup(p: SearchParams, from: string, to: string, pair: DatePair): Lookup {
  return { kind: p.tripType, from, to, date: pair.depart, ret: pair.ret, maxStops: p.maxStops, airline: null };
}

/** Standby legs are nonstop Southwest only; a connection on standby is two chances to get bumped. */
export function southwestLookup(from: string, to: string, date: string): Lookup {
  return { kind: 'ow', from, to, date, ret: null, maxStops: 0, airline: SOUTHWEST };
}

/**
 * First pass: every route, on a few date pairs spread across the dates. For
 * "Apr 10 ± 2" with one sample that's the exact dates, as before.
 */
export function phase1(p: SearchParams, today: string): Lookup[] {
  const rs = routes(p);
  const pairs = datePairs(p, today);
  const samples = spread(pairs, samplesPerRoute(pairs.length, rs.length));
  const out: Lookup[] = [];
  for (const { from, to } of rs) for (const pair of samples) out.push(cashLookup(p, from, to, pair));
  return out;
}

/**
 * Second pass: every date pair (up to the per-route cap) on the cheapest
 * routes from the first pass, plus the Southwest schedules any buddy-pass
 * route among them needs.
 *
 * `done` is what the search already looked up, so the ranking uses the
 * samples it really fetched (even if the first pass ran past midnight), and
 * none of them is fetched again.
 *
 * The cheapest route from each of your own airports is always refined too, so
 * every buddy-pass result has a fair "buy it straight from home" price to beat.
 */
export function phase2(p: SearchParams, done: Lookup[], results: Map<string, FareOption[]>, today: string): Lookup[] {
  const best = new Map<string, { from: string; to: string; price: number }>();
  for (const l of done) {
    if (l.airline !== null) continue;
    const price = cheapest(results.get(lookupKey(l)) ?? [], p);
    if (price === null) continue;
    const k = `${l.from}>${l.to}`;
    const seen = best.get(k);
    if (!seen || price < seen.price) best.set(k, { from: l.from, to: l.to, price });
  }
  const ranked = [...best.values()].sort((a, b) => a.price - b.price);
  const chosen = new Map(ranked.slice(0, REFINE_TOP_ROUTES).map((r) => [`${r.from}>${r.to}`, r]));
  for (const origin of p.origins) {
    const first = ranked.find((r) => r.from === origin);
    if (first) chosen.set(`${first.from}>${first.to}`, first);
  }

  const pairs = refinePairs(p, today);
  const hubs = new Set(activeHubs(p));
  const out: Lookup[] = [];
  for (const { from, to } of chosen.values()) {
    for (const pair of pairs) {
      out.push(cashLookup(p, from, to, pair));
      if (!hubs.has(from)) continue;
      out.push(southwestLookup(p.home, from, pair.depart), southwestLookup(p.home, from, addDays(pair.depart, -1)));
      if (pair.ret) out.push(southwestLookup(from, p.home, pair.ret), southwestLookup(from, p.home, addDays(pair.ret, 1)));
    }
  }
  const already = new Set(done.map(lookupKey));
  return dedupe(out).filter((l) => l.date >= today && !already.has(lookupKey(l)));
}

function cheapest(options: FareOption[], p: SearchParams): number | null {
  let min: number | null = null;
  for (const o of options) if (passes(o, p) && (min === null || o.price < min)) min = o.price;
  return min;
}

function unique(xs: string[]): string[] {
  return [...new Set(xs.map((x) => x.trim().toUpperCase()).filter(Boolean))];
}

function dedupe(ls: Lookup[]): Lookup[] {
  const seen = new Map<string, Lookup>();
  for (const l of ls) seen.set(lookupKey(l), l);
  return [...seen.values()];
}
