import { PLACEMENTS, REFINE_TOP_ROUTES, SCOUT_HUBS, SOUTHWEST } from './config';
import { addDays, datePairs, type DatePair, refinePairs, samplesPerRoute, spread } from './dates';
import { fastestByRoute, passes, sensible } from './fares';
import { DATA } from './places';
import type { FareOption, Lookup, PaidPart, Placement, SearchParams, Segment } from './types';

export function lookupKey(l: Lookup): string {
  const key = [l.kind, l.from, l.to, l.date, l.ret ?? '', l.maxStops ?? 'any', l.airline ?? ''].join('|');
  return l.via ? `${key}|${l.via}` : key;
}

/** A lookup for paid fares: not a Southwest schedule, and not the flights home for a picked outbound. */
export function isFare(l: Lookup): boolean {
  return l.airline === null && l.kind !== 'back';
}

/** The flights home for a round trip whose outbound is `outbound`. */
export function returnLookup(l: Lookup, outbound: Segment[]): Lookup {
  return { kind: 'back', from: l.from, to: l.to, date: l.date, ret: l.ret, maxStops: l.maxStops, airline: null, via: outbound.map((s) => `${s.airline}${s.flightNo}`).join(' ') };
}

/** Hubs only count when buddy passes are on, and home is never its own hub. */
export function activeHubs(p: SearchParams): string[] {
  return p.buddyPass ? unique(p.hubs).filter((h) => h !== p.home) : [];
}

/**
 * Where the search tries the standby. Every change between standby and a
 * ticket is a stop, so a nonstop search can only fly standby the whole way.
 */
export function placements(p: SearchParams): Set<Placement> {
  if (!p.buddyPass) return new Set();
  const chosen = p.standby ?? PLACEMENTS;
  return new Set(p.maxStops === 0 ? chosen.filter((x) => x === 'whole') : chosen);
}

/** Airports paid tickets to your destinations leave from: yours, and the hubs when a standby can come before them. */
export function cashOrigins(p: SearchParams): string[] {
  const where = placements(p);
  return unique([...p.origins, ...(where.has('first') || where.has('middle') ? activeHubs(p) : [])]);
}

/** Every from→to the search prices, before dates: to your destinations, and to the hubs when a standby can come after. */
export function routes(p: SearchParams): { from: string; to: string }[] {
  const out = new Map<string, { from: string; to: string }>();
  const add = (from: string, to: string) => {
    if (from !== to) out.set(`${from}>${to}`, { from, to });
  };
  for (const from of cashOrigins(p)) for (const to of p.destinations) add(from, to);
  const where = placements(p);
  if (where.has('last') || where.has('middle')) for (const from of p.origins) for (const to of activeHubs(p)) add(from, to);
  return [...out.values()];
}

/** Whether a search looks up Southwest from home to each destination: for standby the whole way, and to learn where Southwest flies. */
function probesSouthwest(p: SearchParams): boolean {
  const where = placements(p);
  return where.has('whole') || (where.has('last') && activeHubs(p).length > 0);
}

/** Southwest only flies in North America, the Caribbean and Hawaii, so nowhere else is worth asking about. */
const SOUTHWEST_LAND = new Set([...(DATA.places['continent:NA']?.airports ?? []), ...(DATA.places['state:US-HI']?.airports ?? [])]);

/** Airports the data doesn't list could be anywhere, so they're asked about too. */
export function southwestMightFly(airport: string): boolean {
  return SOUTHWEST_LAND.has(airport) || !DATA.airports[airport];
}

export function cashLookup(p: SearchParams, from: string, to: string, pair: DatePair): Lookup {
  return { kind: p.tripType, from, to, date: pair.depart, ret: pair.ret, maxStops: p.maxStops, airline: null };
}

/** One day of Southwest flights from→to, with as many stops as the search allows; the trip builder keeps those that fit. */
export function southwestLookup(p: Pick<SearchParams, 'maxStops'>, from: string, to: string, date: string): Lookup {
  return { kind: 'ow', from, to, date, ret: null, maxStops: p.maxStops, airline: SOUTHWEST };
}

/** The lookup a paid part of a trip was priced from. */
export function paidLookup(p: SearchParams, part: PaidPart): Lookup {
  return cashLookup(p, part.from, part.to, { depart: part.date, ret: part.ret });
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
  if (probesSouthwest(p)) {
    const days = [...new Set(samples.map((s) => s.depart))];
    for (const to of p.destinations) if (to !== p.home && southwestMightFly(to)) for (const day of days) out.push(southwestLookup(p, p.home, to, day));
  }
  return out;
}

/**
 * The airports that scout a search, or null when it starts from so few that
 * scouting would save nothing.
 */
export function scouts(p: SearchParams): string[] | null {
  const origins = cashOrigins(p);
  if (origins.length <= 2) return null;
  const own = p.origins.find((o) => origins.includes(o));
  const hub = SCOUT_HUBS.find((h) => origins.includes(h) && h !== own) ?? origins.find((o) => o !== own);
  const picked = [own, hub].filter((o) => o !== undefined);
  // A buddy-pass-only search has no airport of its own; two hubs scout instead.
  if (picked.length < 2) picked.push(origins.find((o) => !picked.includes(o))!);
  return picked;
}

/** Scouting: the first pass's lookups from the scouts only. */
export function phase0(p: SearchParams, today: string): Lookup[] {
  const from = new Set(scouts(p) ?? []);
  return phase1(p, today).filter((l) => from.has(l.from));
}

/** After scouting: the rest of the first pass, for the places the scouts found fares to. */
export function afterScouting(p: SearchParams, done: Lookup[], results: Map<string, FareOption[]>, today: string): Lookup[] {
  // A destination goes on if a scout found flights there, or if a scout couldn't tell (the lookup failed,
  // so it has no answer): only a clean "no flights" from every scout rules a place out.
  const sold = new Set(done.filter((l) => !results.has(lookupKey(l)) || results.get(lookupKey(l))!.length > 0).map((l) => l.to));
  const already = new Set(done.map(lookupKey));
  return phase1(p, today).filter((l) => sold.has(l.to) && !already.has(lookupKey(l)));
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
  const where = placements(p);
  const destinations = new Set(p.destinations);
  const best = new Map<string, { from: string; to: string; price: number }>();
  const paid = done.filter(isFare);
  // The same trips the results will show, so a route isn't refined for a fare that gets hidden.
  const fastest = fastestByRoute(paid.map((l) => ({ ...l, options: results.get(lookupKey(l)) ?? [] })), p);
  for (const l of paid) {
    const price = cheapest(results.get(lookupKey(l)) ?? [], p, fastest.get(`${l.from}>${l.to}`));
    if (price === null) continue;
    const k = `${l.from}>${l.to}`;
    const seen = best.get(k);
    if (!seen || price < seen.price) best.set(k, { from: l.from, to: l.to, price });
  }
  // Tickets to a hub only make trips with a standby after them, so they're ranked apart.
  const leaving = new Set([...p.origins, ...(where.has('first') ? activeHubs(p) : [])]);
  const toHubs = [...best.values()].filter((r) => p.origins.includes(r.from) && activeHubs(p).includes(r.to)).sort((a, b) => a.price - b.price);
  const ranked = [...best.values()].filter((r) => destinations.has(r.to) && leaving.has(r.from)).sort((a, b) => a.price - b.price);
  const chosen = new Map(ranked.slice(0, REFINE_TOP_ROUTES).map((r) => [`${r.from}>${r.to}`, r]));
  for (const origin of p.origins) {
    const first = ranked.find((r) => r.from === origin);
    if (first) chosen.set(`${first.from}>${first.to}`, first);
  }

  const pairs = refinePairs(p, today);
  const hubs = new Set(activeHubs(p));
  const sw = (from: string, to: string, date: string) => southwestLookup(p, from, to, date);
  const out: Lookup[] = [];
  for (const { from, to } of chosen.values()) {
    for (const pair of pairs) {
      out.push(cashLookup(p, from, to, pair));
      if (!hubs.has(from)) continue;
      out.push(sw(p.home, from, pair.depart), sw(p.home, from, addDays(pair.depart, -1)));
      if (pair.ret) out.push(sw(from, p.home, pair.ret), sw(from, p.home, addDays(pair.ret, 1)));
    }
  }

  // Where Southwest flies from home, cheapest seat first: whole-way trips go there, and so can a standby after a ticket.
  const flown = southwestReach(p, done, results);
  if (where.has('whole')) {
    for (const to of flown.slice(0, REFINE_TOP_ROUTES)) {
      for (const pair of pairs) {
        out.push(sw(p.home, to, pair.depart));
        if (pair.ret) out.push(sw(to, p.home, pair.ret));
      }
    }
  }
  if (where.has('last')) {
    const trips = toHubs.flatMap((r) => flown.filter((to) => to !== r.to).map((to) => ({ ...r, dest: to })));
    for (const t of trips.slice(0, REFINE_TOP_ROUTES)) {
      for (const pair of pairs) {
        out.push(cashLookup(p, t.from, t.to, pair), sw(t.to, t.dest, pair.depart), sw(t.to, t.dest, addDays(pair.depart, 1)));
        if (pair.ret) out.push(sw(t.dest, t.to, pair.ret), sw(t.dest, t.to, addDays(pair.ret, -1)));
      }
    }
  }
  if (where.has('middle')) {
    const onward = [...best.values()].filter((r) => hubs.has(r.from) && destinations.has(r.to));
    const trips = toHubs
      .flatMap((a) => onward.filter((b) => b.from !== a.to && b.to !== a.to && b.to !== a.from).map((b) => ({ a, b, price: a.price + b.price })))
      .sort((x, y) => x.price - y.price);
    for (const { a, b } of trips.slice(0, REFINE_TOP_ROUTES)) {
      for (const pair of pairs) {
        out.push(cashLookup(p, a.from, a.to, pair), cashLookup(p, b.from, b.to, pair), sw(a.to, b.from, pair.depart));
        if (pair.ret) out.push(sw(b.from, a.to, pair.ret));
      }
    }
  }
  const already = new Set(done.map(lookupKey));
  return dedupe(out).filter((l) => l.date >= today && !already.has(lookupKey(l)));
}

/** Destinations Southwest reached from home in the first pass, by the cheapest seat seen. */
function southwestReach(p: SearchParams, done: Lookup[], results: Map<string, FareOption[]>): string[] {
  const seat = new Map<string, number>();
  for (const l of done) {
    if (l.airline !== SOUTHWEST || l.from !== p.home || !p.destinations.includes(l.to)) continue;
    for (const o of results.get(lookupKey(l)) ?? []) seat.set(l.to, Math.min(seat.get(l.to) ?? Infinity, o.price));
  }
  return [...seat.entries()].sort((a, b) => a[1] - b[1]).map(([to]) => to);
}

function cheapest(options: FareOption[], p: SearchParams, fastest: number | undefined): number | null {
  let min: number | null = null;
  for (const o of options) if (passes(o, p) && sensible(o, fastest, p) && (min === null || o.price < min)) min = o.price;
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
