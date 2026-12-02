import { DEFAULT_HUBS, MAX_LOOKUPS_PER_SEARCH } from './config';
import { phase1 } from './plan';
import { expand, normalizePick, pickName } from './places';
import type { SearchParams } from './types';

const AIRPORT = /^[A-Z]{3}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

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

  const departDate = String(b.departDate ?? '');
  if (!DATE.test(departDate) || Number.isNaN(Date.parse(departDate))) return { ok: false, error: 'Pick a departure date' };
  if (departDate < today) return { ok: false, error: 'Departure date is in the past' };

  const tripType = b.tripType === 'ow' ? 'ow' : 'rt';
  const flexDays = intIn(b.flexDays ?? 0, 0, 3);
  const nights = tripType === 'rt' ? intIn(b.nights, 1, 60) : 0;
  const maxStops = intIn(b.maxStops, 0, 2);
  const maxHours = intIn(b.maxHours, 1, 60);
  const travelers = intIn(b.travelers ?? 1, 1, 9);
  const targetPrice = intIn(b.targetPrice, 1, 100000);
  if (flexDays === null || Number.isNaN(flexDays)) return { ok: false, error: '± days must be 0 to 3' };
  if (nights === null || Number.isNaN(nights)) return { ok: false, error: 'Nights must be 1 to 60' };
  if (Number.isNaN(maxStops)) return { ok: false, error: 'Max stops must be 0, 1, or 2' };
  if (Number.isNaN(maxHours)) return { ok: false, error: 'Max hours must be 1 to 60' };
  if (travelers === null || Number.isNaN(travelers)) return { ok: false, error: 'Travelers must be 1 to 9' };
  if (Number.isNaN(targetPrice)) return { ok: false, error: 'Target price must be a whole dollar amount' };

  const buddyPass = b.buddyPass === true;
  if (originPicks.length === 0 && !buddyPass) return { ok: false, error: 'Add at least one airport to fly from' };

  const params: SearchParams = {
    name: String(b.name ?? '').trim().slice(0, 80),
    home,
    originPicks,
    destinationPicks,
    origins: expand(originPicks),
    destinations: expand(destinationPicks),
    hubs,
    departDate,
    flexDays,
    tripType,
    nights,
    maxStops,
    maxHours,
    travelers,
    buddyPass,
    targetPrice,
    watch: b.watch === true,
  };
  if (params.destinations.length === 0) return { ok: false, error: 'Add a destination airport or place' };
  if (!params.name) params.name = defaultName(params);

  const size = estimate(params, today);
  if (size > MAX_LOOKUPS_PER_SEARCH) {
    return { ok: false, error: `That search needs about ${size} lookups; the limit is ${MAX_LOOKUPS_PER_SEARCH}. Drop some airports or places.` };
  }
  return { ok: true, params };
}

/** First-pass lookups, which is nearly all of a big search's cost. */
export function estimate(p: SearchParams, today: string): number {
  return phase1(p, today).length;
}

function defaultName(p: SearchParams): string {
  const to = p.destinationPicks.map(pickName);
  const from = p.originPicks[0] ? pickName(p.originPicks[0]) : p.home;
  return `${from} to ${to.slice(0, 3).join(', ')}${to.length > 3 ? '…' : ''}`;
}
