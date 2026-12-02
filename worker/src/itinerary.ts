import { BUDDY_BUFFER_MIN, MAX_RESULTS } from './config';
import { legDuration, minutesBetween, passes, stopsOf } from './fares';
import { addDays } from './dates';
import { activeHubs, lookupKey, southwestLookup } from './plan';
import type { BuddyLeg, FareOption, Itinerary, Lookup, SearchParams } from './types';

/**
 * Turns fetched fares into ranked trips.
 *
 * A paid flight from one of your own airports is a plain cash trip. A paid
 * flight from a hub becomes a buddy-pass trip only when Southwest actually
 * flies home→hub that day (or the day before) and hub→home on the way back.
 */
export function buildItineraries(p: SearchParams, lookups: Lookup[], results: Map<string, FareOption[]>): Itinerary[] {
  const origins = new Set(p.origins);
  const hubs = new Set(activeHubs(p));
  const trips: Itinerary[] = [];

  for (const l of lookups) {
    if (l.airline !== null) continue;
    const passing = (results.get(lookupKey(l)) ?? []).filter((o) => passes(o, p)).sort((a, b) => a.price - b.price);
    const best = passing[0];
    if (!best) continue;
    if (origins.has(l.from)) trips.push(trip(p, l, best, null));
    if (hubs.has(l.from)) {
      const buddy = buddyLegs(p, l, best, results);
      if (buddy) trips.push(trip(p, l, best, buddy));
    }
  }

  const direct = trips.filter((t) => t.kind === 'cash').map((t) => t.total);
  const bestDirect = direct.length ? Math.min(...direct) : null;
  for (const t of trips) if (t.kind === 'buddy' && bestDirect !== null) t.savings = bestDirect - t.total;

  const bestPerRoute = new Map<string, Itinerary>();
  for (const t of trips.sort((a, b) => a.total - b.total)) {
    const k = `${t.kind}|${t.from}|${t.to}`;
    if (!bestPerRoute.has(k)) bestPerRoute.set(k, t);
  }
  return [...bestPerRoute.values()].slice(0, MAX_RESULTS);
}

function buddyLegs(
  p: SearchParams,
  l: Lookup,
  fare: FareOption,
  results: Map<string, FareOption[]>,
): { hub: string; out: BuddyLeg; back: BuddyLeg | null } | null {
  const hub = l.from;
  const sameDay = results.get(lookupKey(southwestLookup(p.home, hub, l.date))) ?? [];
  const dayBefore = results.get(lookupKey(southwestLookup(p.home, hub, addDays(l.date, -1)))) ?? [];
  const paidDeparts = fare.segments[0]!.dep;

  const inTime = sameDay
    .map((o) => o.segments[o.segments.length - 1])
    .filter((s) => s !== undefined && minutesBetween(s.arr, paidDeparts) >= BUDDY_BUFFER_MIN)
    .sort((a, b) => a!.arr.localeCompare(b!.arr));

  let out: BuddyLeg;
  if (inTime.length) out = { date: l.date, flights: inTime.length, offDay: false, suggested: inTime[inTime.length - 1]! };
  else if (dayBefore.length) out = { date: addDays(l.date, -1), flights: dayBefore.length, offDay: true, suggested: null };
  else return null;

  if (!l.ret) return { hub, out, back: null };
  // Round-trip results only describe the outbound flight, so the return can
  // only be matched by day; the app tells you to check the landing time.
  const home = results.get(lookupKey(southwestLookup(hub, p.home, l.ret))) ?? [];
  const dayAfter = results.get(lookupKey(southwestLookup(hub, p.home, addDays(l.ret, 1)))) ?? [];
  let back: BuddyLeg;
  if (home.length) back = { date: l.ret, flights: home.length, offDay: false, suggested: null };
  else if (dayAfter.length) back = { date: addDays(l.ret, 1), flights: dayAfter.length, offDay: true, suggested: null };
  else return null;
  return { hub, out, back };
}

function trip(p: SearchParams, l: Lookup, fare: FareOption, buddy: Itinerary['buddy']): Itinerary {
  return {
    kind: buddy ? 'buddy' : 'cash',
    from: l.from,
    to: l.to,
    depart: l.date,
    ret: l.ret,
    perPerson: fare.price,
    total: fare.price * p.travelers,
    airlines: fare.airlines,
    stops: stopsOf(fare),
    durationMin: legDuration(fare.segments),
    segments: fare.segments,
    buddy,
    savings: null,
    googleUrl: googleFlightsUrl(l),
  };
}

export function googleFlightsUrl(l: Lookup): string {
  let q = `Flights from ${l.from} to ${l.to} on ${l.date}`;
  q += l.ret ? ` through ${l.ret}` : ' one way';
  return `https://www.google.com/travel/flights?q=${encodeURIComponent(q)}`;
}
