import { DEFAULT_HUBS, HUB_BUFFER_MIN, MAX_LOOKUPS_PER_SEARCH, PLACEMENTS, REFINE_TOP_ROUTES } from './config';
import { datePairs, datesFor, daysBetween, refinePairs, samplesPerRoute } from './dates';
import { phase1, routes } from './plan';
import { expand, normalizePick, pickName } from './places';
import type { DateRule, Placement, SearchParams } from './types';

const AIRPORT = /^[A-Z]{3}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** A range longer than this is almost certainly a typo, and would make huge pair lists. */
const MAX_RANGE_DAYS = 366;

export type Parsed = { ok: true; params: SearchParams } | { ok: false; error: string };

function airports(v: unknown, field: string): string[] | string {
  if (v === undefined) return [];
  if (!Array.isArray(v)) return `${field} must be a list of airport codes`;
  const typed = v.map((x) => String(x).trim()).filter(Boolean);
  const bad = typed.find((x) => !AIRPORT.test(x.toUpperCase()));
  return bad ? `${bad} is not a 3-letter airport code` : typed.map((x) => x.toUpperCase());
}

/** From and To: airport codes and places, mixed. */
function picks(v: unknown, field: string): string[] | string {
  if (v === undefined) return [];
  if (!Array.isArray(v)) return `${field} must be a list of airports or places`;
  const out: string[] = [];
  for (const x of v) {
    if (String(x).trim() === '') continue;
    const pick = normalizePick(x);
    if (pick === null) return `${String(x).trim()} isn't an airport code or a place we know`;
    if (!out.includes(pick)) out.push(pick);
  }
  return out;
}

function isDate(v: unknown): v is string {
  return typeof v === 'string' && DATE.test(v) && !Number.isNaN(Date.parse(v)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);
}

/** One side of "when": `what` is "leave" or "return", for the messages. */
function dateRule(v: unknown, what: string): DateRule | string {
  if (typeof v !== 'object' || v === null) return `Pick when to ${what}`;
  const r = v as Record<string, unknown>;
  const days = r.weekdays ?? [];
  if (!Array.isArray(days) || !days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) return `Pick ${what} days of the week from Sunday to Saturday`;
  const weekdays = [...new Set(days as number[])].sort();

  if (r.mode === 'exact') {
    if (!isDate(r.date)) return `Pick a ${what} date`;
    const flex = intIn(r.flex ?? 0, 0, 3);
    if (flex === null || Number.isNaN(flex)) return '± days must be 0 to 3';
    return { mode: 'exact', date: r.date, flex, weekdays };
  }
  if (r.mode === 'range') {
    if (!isDate(r.start) || !isDate(r.end)) return `Pick the first and last ${what} dates`;
    if (r.end < r.start) return `The last ${what} date is before the first`;
    if (daysBetween(r.start, r.end) > MAX_RANGE_DAYS) return `Keep the ${what} dates within a year`;
    return { mode: 'range', start: r.start, end: r.end, weekdays };
  }
  if (r.mode === 'months') {
    const months = Array.isArray(r.months) ? [...new Set(r.months.map(String))].sort() : [];
    if (!months.length || !months.every((m) => MONTH.test(m))) return `Pick at least one ${what} month`;
    if (months.length > 13) return `Pick at most 13 ${what} months`;
    return { mode: 'months', months, weekdays };
  }
  return `Pick when to ${what}`;
}

function intIn(v: unknown, min: number, max: number): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : NaN;
}

export function parseSearch(body: unknown, today: string): Parsed {
  if (typeof body !== 'object' || body === null) return { ok: false, error: 'Expected a JSON object' };
  const b = body as Record<string, unknown>;

  const originPicks = picks(b.origins, 'From');
  if (typeof originPicks === 'string') return { ok: false, error: originPicks };
  const destinationPicks = picks(b.destinations, 'To');
  if (typeof destinationPicks === 'string') return { ok: false, error: destinationPicks };
  const hubs = b.hubs === undefined ? DEFAULT_HUBS : airports(b.hubs, 'Buddy-pass cities');
  if (typeof hubs === 'string') return { ok: false, error: hubs };

  const home = String(b.home ?? 'SLC').trim().toUpperCase();
  if (!AIRPORT.test(home)) return { ok: false, error: 'Home must be a 3-letter airport code' };

  const tripType = b.tripType === 'ow' ? 'ow' : 'rt';
  const leave = dateRule(b.leave, 'leave');
  if (typeof leave === 'string') return { ok: false, error: leave };
  const leaveDates = datesFor(leave);
  if (leaveDates.length === 0) return { ok: false, error: 'No leave dates fall on those days of the week' };
  if (leaveDates.every((d) => d < today)) return { ok: false, error: 'The leave dates are all in the past' };

  const ret = tripType === 'rt' ? dateRule(b.ret, 'return') : null;
  if (typeof ret === 'string') return { ok: false, error: ret };
  const minNights = tripType === 'rt' ? intIn(b.minNights, 1, 365) : null;
  const maxNights = tripType === 'rt' ? intIn(b.maxNights, 1, 365) : null;
  if (Number.isNaN(minNights) || Number.isNaN(maxNights)) return { ok: false, error: 'Nights must be 1 to 365' };
  if (minNights !== null && maxNights !== null && minNights > maxNights) return { ok: false, error: 'Fewest nights is more than most nights' };
  const maxStops = intIn(b.maxStops, 0, 2);
  const maxHours = intIn(b.maxHours, 1, 60);
  const travelers = intIn(b.travelers ?? 1, 1, 9);
  const targetPrice = intIn(b.targetPrice, 1, 100000);
  const hubBufferMin = intIn(b.hubBufferMin, 0, 720) ?? HUB_BUFFER_MIN;
  if (Number.isNaN(maxStops)) return { ok: false, error: 'Max stops must be 0, 1, or 2' };
  if (Number.isNaN(maxHours)) return { ok: false, error: 'Max hours must be 1 to 60' };
  if (travelers === null || Number.isNaN(travelers)) return { ok: false, error: 'Travelers must be 1 to 9' };
  if (Number.isNaN(targetPrice)) return { ok: false, error: 'Target price must be a whole dollar amount' };
  if (Number.isNaN(hubBufferMin)) return { ok: false, error: 'Time at the hub must be 0 to 720 minutes' };

  const buddyPass = b.buddyPass === true;
  if (originPicks.length === 0 && !buddyPass) return { ok: false, error: 'Add at least one airport to fly from' };
  const standby = b.standby === undefined ? PLACEMENTS : b.standby;
  if (!Array.isArray(standby) || !standby.every((x) => PLACEMENTS.includes(x as Placement))) {
    return { ok: false, error: `Standby can go ${PLACEMENTS.join(', ')}` };
  }
  if (buddyPass && standby.length === 0) return { ok: false, error: 'Pick at least one place for the Southwest standby to go' };

  const params: SearchParams = {
    name: String(b.name ?? '').trim().slice(0, 80),
    home,
    originPicks,
    destinationPicks,
    origins: expand(originPicks),
    destinations: expand(destinationPicks),
    hubs,
    tripType,
    leave,
    ret,
    minNights,
    maxNights,
    maxStops,
    maxHours,
    hideSlow: b.hideSlow !== false,
    hubBufferMin,
    travelers,
    buddyPass,
    // In the usual order, whatever order they came in.
    standby: PLACEMENTS.filter((x) => standby.includes(x)),
    targetPrice,
    watch: b.watch === true,
  };
  if (params.destinations.length === 0) return { ok: false, error: 'Add a destination airport or place' };
  if (!params.name) params.name = defaultName(params);
  if (datePairs(params, today).length === 0) {
    return { ok: false, error: 'No return date comes after a leave date with those nights. Check the dates.' };
  }

  const size = estimate(params, today).lookups;
  if (size > MAX_LOOKUPS_PER_SEARCH) {
    return { ok: false, error: `That search needs about ${size} lookups; the limit is ${MAX_LOOKUPS_PER_SEARCH}. Drop some airports or places.` };
  }
  return { ok: true, params };
}

export interface Estimate {
  /** First-pass lookups, which is nearly all of a big search's cost, and what the limit applies to. */
  lookups: number;
  /** Leave/return combinations the dates allow. */
  pairs: number;
  /** How many of them the first pass tries on every route. */
  samples: number;
  /** How many the cheapest routes then try each. */
  refine: number;
  /** A rough ceiling on second-pass cash lookups, for the time estimate. */
  later: number;
}

export function estimate(p: SearchParams, today: string): Estimate {
  const pairs = datePairs(p, today).length;
  const routeCount = routes(p).length;
  const samples = samplesPerRoute(pairs, routeCount);
  const refine = refinePairs(p, today).length;
  const refined = Math.min(routeCount, REFINE_TOP_ROUTES + p.origins.length);
  return { lookups: phase1(p, today).length, pairs, samples, refine, later: refined * Math.max(refine - samples, 0) };
}

function defaultName(p: SearchParams): string {
  const to = p.destinationPicks.map(pickName);
  const from = p.originPicks[0] ? pickName(p.originPicks[0]) : p.home;
  return `${from} to ${to.slice(0, 3).join(', ')}${to.length > 3 ? '…' : ''}`;
}
