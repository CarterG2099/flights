import { HUB_BUFFER_MIN, MAX_RESULTS } from './config';
import { fastestByRoute, legDuration, minutesBetween, passes, sensible, stopsOf } from './fares';
import { addDays } from './dates';
import { activeHubs, isFare, lookupKey, returnLookup, southwestLookup } from './plan';
import type { BuddyLeg, FareOption, Itinerary, Lookup, SearchParams, Segment } from './types';

/**
 * Turns fetched fares into ranked trips.
 *
 * A paid flight from one of your own airports is a plain cash trip. A paid
 * flight from a hub becomes a buddy-pass trip only when Southwest actually
 * flies home→hub that day (or the day before) and hub→home on the way back.
 */
export function buildItineraries(
  p: SearchParams,
  lookups: Lookup[],
  results: Map<string, FareOption[]>,
  fetchedAt: Map<string, number> = new Map(),
): Itinerary[] {
  const origins = new Set(p.origins);
  const hubs = new Set(activeHubs(p));
  const trips: Itinerary[] = [];
  const paid = lookups.filter(isFare);
  const fastest = fastestByRoute(paid.map((l) => ({ ...l, options: results.get(lookupKey(l)) ?? [] })), p);

  for (const l of paid) {
    const passing = (results.get(lookupKey(l)) ?? []).filter((o) => passes(o, p)).sort((a, b) => a.price - b.price);
    const route = fastest.get(`${l.from}>${l.to}`);
    const best = passing.find((o) => sensible(o, route, p));
    if (!best) continue;
    const skipped = passing[0]!;
    const hiddenCheaper = skipped.price < best.price ? { perPerson: skipped.price, durationMin: legDuration(skipped.segments) } : null;
    // A trip's price is as old as the oldest fetch it rests on.
    const seen = (keys: string[]) => {
      const times = keys.map((k) => fetchedAt.get(k)).filter((t) => t !== undefined);
      return times.length ? Math.min(...times) : null;
    };
    // The flights home, once fetched for this outbound: the option priced like the outbound, or the cheapest.
    const backKey = l.ret ? lookupKey(returnLookup(l, best.segments)) : null;
    const homeward = backKey ? [...(results.get(backKey) ?? [])].sort((a, b) => a.price - b.price) : [];
    const ret = homeward.find((o) => o.price === best.price) ?? homeward[0];
    const returnSegments = ret ? ret.segments : null;
    if (origins.has(l.from)) trips.push({ ...trip(p, l, best, null), returnSegments, hiddenCheaper, fetchedAt: seen([lookupKey(l)]) });
    if (hubs.has(l.from)) {
      const used: string[] = [lookupKey(l)];
      const buddy = buddyLegs(p, l, best, results, used, returnSegments);
      if (buddy) trips.push({ ...trip(p, l, best, buddy), returnSegments, hiddenCheaper, fetchedAt: seen(used) });
    }
  }

  // A buddy trip saves against buying a ticket to the same place from your own airports.
  const cashTo = new Map<string, number>();
  for (const t of trips) if (t.kind === 'cash') cashTo.set(t.to, Math.min(cashTo.get(t.to) ?? Infinity, t.total));
  for (const t of trips) {
    const cash = cashTo.get(t.to);
    if (t.kind === 'buddy' && cash !== undefined) t.savings = cash - t.total;
  }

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
  used: string[],
  returnSegments: Segment[] | null,
): { hub: string; out: BuddyLeg; back: BuddyLeg | null } | null {
  const hub = l.from;
  const schedule = (from: string, to: string, date: string) => {
    const key = lookupKey(southwestLookup(from, to, date));
    return { key, flights: results.get(key) ?? [] };
  };
  const sameDayKey = schedule(p.home, hub, l.date);
  const dayBeforeKey = schedule(p.home, hub, addDays(l.date, -1));
  const sameDay = sameDayKey.flights;
  const dayBefore = dayBeforeKey.flights;
  const paidDeparts = fare.segments[0]!.dep;
  const buffer = p.hubBufferMin ?? HUB_BUFFER_MIN;

  const landing = sameDay
    .map((o) => o.segments[o.segments.length - 1])
    .filter((s) => s !== undefined)
    .sort((a, b) => a.dep.localeCompare(b.dep));
  const inTime = landing.filter((s) => minutesBetween(s.arr, paidDeparts) >= buffer);

  let out: BuddyLeg;
  if (inTime.length) {
    const suggested = inTime[0]!;
    const backups = inTime.length - 1;
    const risk = backups >= 2 ? 'safe' : backups === 1 ? 'tight' : 'risky';
    out = { date: l.date, flights: inTime.length, offDay: false, suggested, backups, risk, backupPrice: cheapestSeat(sameDay) };
    used.push(sameDayKey.key);
  } else if (dayBefore.length) {
    // A night at the hub: any flight that day will do, and the next one is the fallback.
    const risk = dayBefore.length >= 2 ? 'safe' : 'tight';
    out = { date: addDays(l.date, -1), flights: dayBefore.length, offDay: true, suggested: null, backups: dayBefore.length - 1, risk, backupPrice: cheapestSeat(dayBefore) };
    used.push(dayBeforeKey.key);
  } else return null;

  if (!l.ret) return { hub, out, back: null };
  const lands = returnSegments?.[returnSegments.length - 1]?.arr;
  if (lands) {
    const back = homeAfterLanding(hub, p.home, lands, buffer, [l.ret, addDays(l.ret, 1)], schedule);
    if (!back) return null;
    used.push(back.key);
    return { hub, out, back: back.leg };
  }
  // Until the flights home are fetched, the return can only be matched by day;
  // the app tells you to check the landing time.
  const homeKey = schedule(hub, p.home, l.ret);
  const dayAfterKey = schedule(hub, p.home, addDays(l.ret, 1));
  const home = homeKey.flights;
  const dayAfter = dayAfterKey.flights;
  let back: BuddyLeg;
  // Without the return's landing time, the most flights that day is the best guide.
  if (home.length) {
    back = { date: l.ret, flights: home.length, offDay: false, suggested: null, backups: null, risk: home.length >= 3 ? 'safe' : 'tight', backupPrice: cheapestSeat(home) };
    used.push(homeKey.key);
  } else if (dayAfter.length) {
    back = { date: addDays(l.ret, 1), flights: dayAfter.length, offDay: true, suggested: null, backups: dayAfter.length - 1, risk: 'tight', backupPrice: cheapestSeat(dayAfter) };
    used.push(dayAfterKey.key);
  } else return null;
  return { hub, out, back };
}

/**
 * Standby home from the hub once the flight home has landed there (`lands`,
 * local time): the first Southwest flight leaving at least `bufferMin` later,
 * with the later ones as fallbacks, that day or else the next. `days` are the
 * dates whose schedules were fetched.
 */
function homeAfterLanding(
  hub: string,
  home: string,
  lands: string,
  bufferMin: number,
  days: string[],
  schedule: (from: string, to: string, date: string) => { key: string; flights: FareOption[] },
): { leg: BuddyLeg; key: string } | null {
  const landDay = lands.slice(0, 10);
  for (const date of [landDay, addDays(landDay, 1)]) {
    if (!days.includes(date)) continue;
    const { key, flights } = schedule(hub, home, date);
    const offDay = date !== landDay;
    const legs = flights
      .flatMap((o) => o.segments.slice(0, 1))
      .filter((s) => offDay || minutesBetween(lands, s.dep) >= bufferMin)
      .sort((a, b) => a.dep.localeCompare(b.dep));
    if (!legs.length) continue;
    const backups = legs.length - 1;
    const risk = offDay ? (legs.length >= 2 ? 'safe' : 'tight') : backups >= 2 ? 'safe' : backups === 1 ? 'tight' : 'risky';
    return { key, leg: { date, flights: legs.length, offDay, suggested: legs[0]!, backups, risk, backupPrice: cheapestSeat(flights) } };
  }
  return null;
}

function cheapestSeat(schedule: FareOption[]): number | null {
  const prices = schedule.map((o) => o.price).filter((p) => p > 0);
  return prices.length ? Math.min(...prices) : null;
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
    returnSegments: null,
    buddy,
    savings: null,
    hiddenCheaper: null,
    fetchedAt: null,
    googleUrl: googleFlightsUrl(l),
  };
}

export function googleFlightsUrl(l: Lookup): string {
  let q = `Flights from ${l.from} to ${l.to} on ${l.date}`;
  q += l.ret ? ` through ${l.ret}` : ' one way';
  return `https://www.google.com/travel/flights?q=${encodeURIComponent(q)}`;
}
