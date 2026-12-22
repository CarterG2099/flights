import { HUB_BUFFER_MIN, MAX_RESULTS, SOUTHWEST } from './config';
import { fastestByRoute, legDuration, minutesBetween, passes, sensible } from './fares';
import { addDays, nightsAllowed } from './dates';
import { activeHubs, isFare, lookupKey, placements, returnLookup, southwestLookup } from './plan';
import type { BuddyLeg, FareOption, Itinerary, Lookup, PaidPart, Placement, SearchParams, Segment, StandbyPart, TripPart } from './types';

/** The cheapest sensible ticket on one paid lookup, with what's needed to build trips from it. */
interface Ticket {
  part: PaidPart;
  key: string;
  hiddenCheaper: Itinerary['hiddenCheaper'];
}

/** A standby leg and the Southwest schedule it came from. */
interface Found {
  leg: BuddyLeg;
  key: string;
}

/**
 * Turns fetched fares into ranked trips.
 *
 * A paid ticket from one of your own airports to a destination is a plain cash
 * trip. With a buddy pass, Southwest standby can also go before a ticket
 * (first), between two tickets (middle), after one (last) or the whole way,
 * but only where Southwest actually flies at times that leave the hour at the
 * hub, going and coming home.
 */
export function buildItineraries(
  p: SearchParams,
  lookups: Lookup[],
  results: Map<string, FareOption[]>,
  fetchedAt: Map<string, number> = new Map(),
): Itinerary[] {
  const where = placements(p);
  const origins = new Set(p.origins);
  const hubs = new Set(activeHubs(p));
  const destinations = new Set(p.destinations);
  const paid = lookups.filter(isFare);
  const fastest = fastestByRoute(paid.map((l) => ({ ...l, options: results.get(lookupKey(l)) ?? [] })), p);
  const tickets = paid.map((l) => ticket(p, l, results, fastest)).filter((t) => t !== null);
  const schedule = (from: string, to: string, date: string) => {
    const key = lookupKey(southwestLookup(p, from, to, date));
    return { key, flights: results.get(key) ?? [] };
  };
  const buffer = p.hubBufferMin ?? HUB_BUFFER_MIN;
  // A trip's price is as old as the oldest fetch it rests on.
  const seen = (keys: string[]) => {
    const times = keys.map((k) => fetchedAt.get(k)).filter((t) => t !== undefined);
    return times.length ? Math.min(...times) : null;
  };
  const trips: Itinerary[] = [];
  const add = (placement: Placement | null, parts: TripPart[], keys: string[], hiddenCheaper: Itinerary['hiddenCheaper'], depart: string, ret: string | null) => {
    trips.push(assemble(p, placement, parts, depart, ret, hiddenCheaper, seen(keys)));
  };

  /**
   * The standby from→to between `before` (the ticket flown first, if any) and
   * `after` (the ticket flown next), going out and coming home, or null when
   * Southwest has nothing that fits within the stops.
   */
  const standby = (from: string, to: string, before: PaidPart | null, after: PaidPart | null, day: string, ret: string | null) => {
    const around = [before, after].filter((t) => t !== null);
    // Each change between standby and a ticket is a stop, and so is each stop on a ticket.
    const budget = (legs: (Segment[] | null)[]) =>
      p.maxStops === null ? null : p.maxStops - around.length - legs.reduce((n, segs) => n + Math.max(0, (segs?.length ?? 1) - 1), 0);
    const landed = before?.segments.at(-1)?.arr ?? null;
    const leaves = after?.segments[0]?.dep ?? null;
    // Without a ticket before it, a standby first can go the day before and wait at the hub; otherwise the day after.
    const outDays = before ? [landed!.slice(0, 10), addDays(landed!.slice(0, 10), 1)] : after ? [day, addDays(day, -1)] : [day];
    const out = standbyLeg(schedule, from, to, outDays, { landed, leaves }, buffer, budget(around.map((t) => t.segments)));
    if (!out) return null;
    const keys = [out.key];
    if (!ret) return { part: { kind: 'standby', from, to, out: out.leg, back: null } as StandbyPart, keys };
    // Coming home the order flips: `after`'s flight home comes before the standby, `before`'s after it.
    const homeLanded = after ? (after.returnSegments?.at(-1)?.arr ?? 'unknown') : null;
    const homeLeaves = before ? (before.returnSegments?.[0]?.dep ?? 'unknown') : null;
    const known = homeLanded !== 'unknown' && homeLeaves !== 'unknown';
    const anchor = homeLanded && homeLanded !== 'unknown' ? homeLanded.slice(0, 10) : homeLeaves && homeLeaves !== 'unknown' ? homeLeaves.slice(0, 10) : ret;
    const backDays = !after && !before ? [anchor] : after ? [anchor, addDays(anchor, 1)] : [anchor, addDays(anchor, -1)];
    const homeStops = budget(around.map((t) => t.returnSegments ?? t.segments));
    const back = known
      ? standbyLeg(schedule, to, from, backDays, { landed: homeLanded, leaves: homeLeaves }, buffer, homeStops)
      : byDay(schedule, to, from, backDays, homeStops);
    if (!back) return null;
    keys.push(back.key);
    return { part: { kind: 'standby', from, to, out: out.leg, back: back.leg } as StandbyPart, keys };
  };

  for (const t of tickets) {
    const { part: tk } = t;
    if (origins.has(tk.from) && destinations.has(tk.to)) add(null, [tk], [t.key], t.hiddenCheaper, tk.date, tk.ret);
    if (where.has('first') && hubs.has(tk.from) && destinations.has(tk.to)) {
      const sb = standby(p.home, tk.from, null, tk, tk.date, tk.ret);
      if (sb) add('first', [sb.part, tk], [t.key, ...sb.keys], t.hiddenCheaper, tk.date, tk.ret);
    }
    if (where.has('last') && origins.has(tk.from) && hubs.has(tk.to)) {
      for (const to of p.destinations) {
        if (to === tk.to || to === tk.from) continue;
        const sb = standby(tk.to, to, tk, null, tk.date, tk.ret);
        if (sb) add('last', [tk, sb.part], [t.key, ...sb.keys], t.hiddenCheaper, tk.date, tk.ret);
      }
    }
  }

  if (where.has('middle')) {
    const onward = tickets.filter((t) => hubs.has(t.part.from) && destinations.has(t.part.to));
    for (const a of tickets.filter((t) => origins.has(t.part.from) && hubs.has(t.part.to))) {
      for (const b of onward) {
        const [x, y] = [a.part, b.part];
        if (y.date !== x.date || y.ret !== x.ret || y.from === x.to || y.to === x.to || y.to === x.from) continue;
        const sb = standby(x.to, y.from, x, y, x.date, x.ret);
        if (sb) add('middle', [x, sb.part, y], [a.key, b.key, ...sb.keys], null, x.date, x.ret);
      }
    }
  }

  if (where.has('whole')) {
    const days = (from: string, to: string) =>
      lookups.filter((l) => l.airline === SOUTHWEST && l.from === from && l.to === to).map((l) => l.date);
    for (const to of p.destinations) {
      if (to === p.home) continue;
      for (const day of new Set(days(p.home, to))) {
        const rets = p.tripType === 'rt' ? [...new Set(days(to, p.home))].filter((r) => nightsAllowed(p, day, r)) : [null];
        for (const ret of rets) {
          const sb = standby(p.home, to, null, null, day, ret);
          if (sb) add('whole', [sb.part], sb.keys, null, day, ret);
        }
      }
    }
  }

  // A buddy trip saves against buying a ticket to the same place from your own airports.
  const cashTo = new Map<string, number>();
  for (const t of trips) if (t.kind === 'cash') cashTo.set(t.to, Math.min(cashTo.get(t.to) ?? Infinity, t.total));
  for (const t of trips) {
    const cash = cashTo.get(t.to);
    if (t.kind === 'buddy' && cash !== undefined) t.savings = cash - t.total;
  }

  // The cheapest of each way to go; among free ones, the one least likely to strand you.
  const bestPerRoute = new Map<string, Itinerary>();
  for (const t of trips.sort((a, b) => a.total - b.total || riskRank(a) - riskRank(b) || a.depart.localeCompare(b.depart))) {
    const k = `${t.placement}|${t.parts.map((x) => `${x.from}>${x.to}`).join('|')}`;
    if (!bestPerRoute.has(k)) bestPerRoute.set(k, t);
  }
  return [...bestPerRoute.values()].slice(0, MAX_RESULTS);
}

function ticket(p: SearchParams, l: Lookup, results: Map<string, FareOption[]>, fastest: Map<string, number>): Ticket | null {
  const passing = (results.get(lookupKey(l)) ?? []).filter((o) => passes(o, p)).sort((a, b) => a.price - b.price);
  const best = passing.find((o) => sensible(o, fastest.get(`${l.from}>${l.to}`), p));
  if (!best) return null;
  const skipped = passing[0]!;
  const hiddenCheaper = skipped.price < best.price ? { perPerson: skipped.price, durationMin: legDuration(skipped.segments) } : null;
  // The flights home, once fetched for this outbound: the option priced like the outbound, or the cheapest.
  const backKey = l.ret ? lookupKey(returnLookup(l, best.segments)) : null;
  const homeward = backKey ? [...(results.get(backKey) ?? [])].sort((a, b) => a.price - b.price) : [];
  const ret = homeward.find((o) => o.price === best.price) ?? homeward[0];
  return {
    key: lookupKey(l),
    hiddenCheaper,
    part: {
      kind: 'paid',
      from: l.from,
      to: l.to,
      date: l.date,
      ret: l.ret,
      perPerson: best.price,
      airlines: best.airlines,
      segments: best.segments,
      returnSegments: ret ? ret.segments : null,
      googleUrl: googleBookingUrl(l, best.segments, ret ? ret.segments : null) ?? googleFlightsUrl(l),
    },
  };
}

type Schedule = (from: string, to: string, date: string) => { key: string; flights: FareOption[] };

/**
 * A standby leg from→to: the earliest Southwest flight that leaves `bufferMin`
 * after `landed` (the ticket before it, local time at `from`) and lands
 * `bufferMin` before `leaves` (the ticket after it, at `to`), with the later
 * ones that also fit as fallbacks. The first of `days` is the trip's own day;
 * the next is a night at the airport. Null when no day has a flight that fits.
 */
function standbyLeg(
  schedule: Schedule,
  from: string,
  to: string,
  days: string[],
  { landed, leaves }: { landed: string | null; leaves: string | null },
  bufferMin: number,
  maxStops: number | null,
): Found | null {
  if (maxStops !== null && maxStops < 0) return null;
  for (const [i, date] of days.entries()) {
    const { key, flights } = schedule(from, to, date);
    const fits = flights
      .filter((o) => o.segments.length && (maxStops === null || o.segments.length - 1 <= maxStops))
      .filter((o) => landed === null || minutesBetween(landed, o.segments[0]!.dep) >= bufferMin)
      .filter((o) => leaves === null || minutesBetween(o.segments.at(-1)!.arr, leaves) >= bufferMin)
      .sort((a, b) => a.segments[0]!.dep.localeCompare(b.segments[0]!.dep));
    if (!fits.length) continue;
    const offDay = i > 0;
    const backups = fits.length - 1;
    const risk = offDay ? (fits.length >= 2 ? 'safe' : 'tight') : backups >= 2 ? 'safe' : backups === 1 ? 'tight' : 'risky';
    return { key, leg: { date, flights: fits.length, offDay, suggested: fits[0]!.segments, backups, risk, backupPrice: cheapestSeat(flights) } };
  }
  return null;
}

/**
 * Until a ticket's flights home are fetched, the standby home can only be
 * matched by day; the most flights that day is the best guide, and the app
 * says to check the times.
 */
function byDay(schedule: Schedule, from: string, to: string, days: string[], maxStops: number | null): Found | null {
  if (maxStops !== null && maxStops < 0) return null;
  for (const [i, date] of days.entries()) {
    const { key, flights } = schedule(from, to, date);
    const n = flights.filter((o) => o.segments.length && (maxStops === null || o.segments.length - 1 <= maxStops)).length;
    if (!n) continue;
    const offDay = i > 0;
    return { key, leg: { date, flights: n, offDay, suggested: null, backups: null, risk: !offDay && n >= 3 ? 'safe' : 'tight', backupPrice: cheapestSeat(flights) } };
  }
  return null;
}

function cheapestSeat(schedule: FareOption[]): number | null {
  const prices = schedule.map((o) => o.price).filter((p) => p > 0);
  return prices.length ? Math.min(...prices) : null;
}

const RISK_RANK = { safe: 0, tight: 1, risky: 2 };

function riskRank(t: Itinerary): number {
  const sb = t.parts.find((x) => x.kind === 'standby');
  if (!sb) return 0;
  return Math.max(RISK_RANK[sb.out.risk], sb.back ? RISK_RANK[sb.back.risk] : 0);
}

function assemble(
  p: SearchParams,
  placement: Placement | null,
  parts: TripPart[],
  depart: string,
  ret: string | null,
  hiddenCheaper: Itinerary['hiddenCheaper'],
  fetchedAt: number | null,
): Itinerary {
  const tickets = parts.filter((x) => x.kind === 'paid');
  const perPerson = tickets.reduce((n, x) => n + x.perPerson, 0);
  const segments = parts.flatMap((x) => (x.kind === 'paid' ? x.segments : (x.out.suggested ?? [])));
  const home = ret ? [...parts].reverse().map((x) => (x.kind === 'paid' ? x.returnSegments : (x.back?.suggested ?? null))) : [];
  const airlines = [...new Set(parts.flatMap((x) => (x.kind === 'paid' ? x.airlines : ['Southwest'])))];
  const first = parts[0]!;
  const last = parts.at(-1)!;
  return {
    kind: placement ? 'buddy' : 'cash',
    placement,
    from: first.from,
    to: last.to,
    depart,
    ret,
    perPerson,
    total: perPerson * p.travelers,
    airlines,
    stops: Math.max(0, segments.length - 1),
    durationMin: legDuration(segments),
    segments,
    returnSegments: ret && home.every((s) => s !== null) ? home.flat() : null,
    parts,
    savings: null,
    hiddenCheaper,
    fetchedAt,
    googleUrl: tickets[0]?.googleUrl ?? googleFlightsUrl(southwestLookup(p, first.from, last.to, depart)),
  };
}

/**
 * Trips saved before they had parts: a ticket, with a nonstop standby from
 * home first on a buddy-pass trip. Newer trips come back unchanged.
 */
export function upgradeTrip(p: SearchParams, t: Itinerary): Itinerary {
  if (t.parts) return t;
  const old = t as Itinerary & { buddy?: { hub: string; out: OldLeg; back: OldLeg | null } | null };
  const ticket: PaidPart = {
    kind: 'paid',
    from: t.from,
    to: t.to,
    date: t.depart,
    ret: t.ret,
    perPerson: t.perPerson,
    airlines: t.airlines,
    segments: t.segments,
    returnSegments: t.returnSegments,
    googleUrl: t.googleUrl,
  };
  const { buddy, ...rest } = old;
  if (!buddy) return { ...rest, placement: null, parts: [ticket] };
  const leg = (l: OldLeg): BuddyLeg => ({ ...l, suggested: l.suggested ? [l.suggested] : null });
  const sb: StandbyPart = { kind: 'standby', from: p.home, to: buddy.hub, out: leg(buddy.out), back: buddy.back ? leg(buddy.back) : null };
  return { ...rest, placement: 'first', from: p.home, parts: [sb, ticket] };
}

type OldLeg = Omit<BuddyLeg, 'suggested'> & { suggested: Segment | null };

/**
 * Google Flights' booking page for these exact flights, where the ways to buy
 * them are listed. Its `tfs` is the same encoding Google's own page uses (as
 * the scraper's flight library builds it). Null when a flight number is missing
 * or the flights home aren't known yet.
 */
export function googleBookingUrl(l: Lookup, out: Segment[], back: Segment[] | null): string | null {
  const legs: [string, Segment[]][] = [[l.date, out]];
  if (l.ret) {
    if (!back) return null;
    legs.push([l.ret, back]);
  }
  if (legs.some(([, segs]) => !segs.length || segs.some((s) => !s.flightNo || !s.airline))) return null;
  const airport = (code: string) => [...varintField(1, 1n), ...lenField(2, text(code))];
  const flight = (s: Segment) => [
    ...lenField(1, text(s.from)),
    ...lenField(2, text(s.dep.slice(0, 10))),
    ...lenField(3, text(s.to)),
    ...lenField(5, text(s.airline)),
    ...lenField(6, text(s.flightNo)),
  ];
  const leg = (date: string, segs: Segment[]) => [
    ...lenField(2, text(date)),
    ...segs.flatMap((s) => lenField(4, flight(s))),
    ...lenField(13, airport(segs[0]!.from)),
    ...lenField(14, airport(segs.at(-1)!.to)),
  ];
  // Google's "any number of stops" is the largest 64-bit number.
  const maxStops = l.maxStops === null ? (1n << 64n) - 1n : BigInt(l.maxStops);
  const payload = [
    ...varintField(1, 28n),
    ...varintField(2, l.ret ? 2n : 1n),
    ...legs.flatMap(([date, segs]) => lenField(3, leg(date, segs))),
    ...varintField(8, 1n),
    ...varintField(9, 1n),
    ...varintField(14, 1n),
    ...lenField(16, varintField(1, maxStops)),
    ...varintField(19, l.ret ? 1n : 2n),
  ];
  const tfs = btoa(String.fromCharCode(...payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return `https://www.google.com/travel/flights/booking?tfs=${tfs}&hl=en&curr=USD`;
}

const text = (s: string) => [...new TextEncoder().encode(s)];

function varint(n: bigint): number[] {
  const out: number[] = [];
  while (n > 0x7fn) {
    out.push(Number(n & 0x7fn) | 0x80);
    n >>= 7n;
  }
  out.push(Number(n));
  return out;
}

const varintField = (field: number, n: bigint) => [...varint(BigInt(field << 3)), ...varint(n)];
const lenField = (field: number, data: number[]) => [...varint(BigInt((field << 3) | 2)), ...varint(BigInt(data.length)), ...data];

export function googleFlightsUrl(l: Lookup): string {
  let q = `Flights from ${l.from} to ${l.to} on ${l.date}`;
  q += l.ret ? ` through ${l.ret}` : ' one way';
  return `https://www.google.com/travel/flights?q=${encodeURIComponent(q)}`;
}
