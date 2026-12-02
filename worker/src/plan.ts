import { ANYWHERE, REFINE_TOP_ROUTES, REGIONS, SOUTHWEST } from './config';
import { passes } from './fares';
import type { FareOption, Lookup, SearchParams } from './types';

export function lookupKey(l: Lookup): string {
  return [l.kind, l.from, l.to, l.date, l.ret ?? '', l.maxStops ?? 'any', l.airline ?? ''].join('|');
}

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function destinationsFor(p: SearchParams): string[] {
  const regionKeys = p.regions.includes(ANYWHERE) ? Object.keys(REGIONS) : p.regions;
  const fromRegions = regionKeys.flatMap((r) => REGIONS[r]?.airports ?? []);
  return unique([...p.destinations, ...fromRegions]);
}

/** Hubs only count when buddy passes are on, and home is never its own hub. */
export function activeHubs(p: SearchParams): string[] {
  return p.buddyPass ? unique(p.hubs).filter((h) => h !== p.home) : [];
}

export function cashOrigins(p: SearchParams): string[] {
  return unique([...p.origins, ...activeHubs(p)]);
}

export function returnDate(p: SearchParams, depart: string): string | null {
  return p.tripType === 'rt' ? addDays(depart, p.nights) : null;
}

export function cashLookup(p: SearchParams, from: string, to: string, depart: string): Lookup {
  return { kind: p.tripType, from, to, date: depart, ret: returnDate(p, depart), maxStops: p.maxStops, airline: null };
}

/** Standby legs are nonstop Southwest only; a connection on standby is two chances to get bumped. */
export function southwestLookup(from: string, to: string, date: string): Lookup {
  return { kind: 'ow', from, to, date, ret: null, maxStops: 0, airline: SOUTHWEST };
}

/** First pass: the exact date, every origin against every destination. */
export function phase1(p: SearchParams, today: string): Lookup[] {
  if (p.departDate < today) return [];
  const out: Lookup[] = [];
  for (const from of cashOrigins(p)) {
    for (const to of destinationsFor(p)) {
      if (from !== to) out.push(cashLookup(p, from, to, p.departDate));
    }
  }
  return out;
}

/**
 * Second pass: ±days on the cheapest routes from the first pass, plus the
 * Southwest schedules any buddy-pass route among them needs.
 *
 * The cheapest route from each of your own airports is always refined too, so
 * every buddy-pass result has a fair "buy it straight from home" price to beat.
 */
export function phase2(p: SearchParams, results: Map<string, FareOption[]>, today: string): Lookup[] {
  const best = new Map<string, { from: string; to: string; price: number }>();
  for (const l of phase1(p, today)) {
    const price = cheapest(results.get(lookupKey(l)) ?? [], p);
    if (price === null) continue;
    best.set(`${l.from}>${l.to}`, { from: l.from, to: l.to, price });
  }
  const ranked = [...best.values()].sort((a, b) => a.price - b.price);
  const chosen = new Map(ranked.slice(0, REFINE_TOP_ROUTES).map((r) => [`${r.from}>${r.to}`, r]));
  for (const origin of p.origins) {
    const first = ranked.find((r) => r.from === origin);
    if (first) chosen.set(`${first.from}>${first.to}`, first);
  }

  const offsets: number[] = [];
  for (let i = -p.flexDays; i <= p.flexDays; i++) offsets.push(i);
  const departs = offsets.map((o) => addDays(p.departDate, o)).filter((d) => d >= today);

  const hubs = new Set(activeHubs(p));
  const out: Lookup[] = [];
  for (const { from, to } of chosen.values()) {
    for (const d of departs) {
      if (d !== p.departDate) out.push(cashLookup(p, from, to, d));
      if (!hubs.has(from)) continue;
      out.push(southwestLookup(p.home, from, d), southwestLookup(p.home, from, addDays(d, -1)));
      const ret = returnDate(p, d);
      if (ret) out.push(southwestLookup(from, p.home, ret), southwestLookup(from, p.home, addDays(ret, 1)));
    }
  }
  return dedupe(out).filter((l) => l.date >= today);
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
