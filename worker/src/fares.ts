import { MAX_OVERNIGHTS, OVERNIGHT_MIN, SLOW_FACTOR } from './config';
import type { FareOption, SearchParams, Segment } from './types';

/** Minutes between two local times at the same airport. */
export function minutesBetween(a: string, b: string): number {
  return (Date.parse(`${b}:00Z`) - Date.parse(`${a}:00Z`)) / 60000;
}

/**
 * Door-to-door time for one leg: flying time plus each layover.
 *
 * Departure and arrival are local times in different time zones, so the
 * difference between them is wrong. Each layover starts and ends at the same
 * airport, so those differences are safe.
 */
export function legDuration(segments: Segment[]): number {
  let total = 0;
  segments.forEach((s, i) => {
    total += s.durationMin;
    const prev = segments[i - 1];
    if (prev) total += minutesBetween(prev.arr, s.dep);
  });
  return total;
}

export function stopsOf(o: FareOption): number {
  return Math.max(0, o.segments.length - 1);
}

export function passes(o: FareOption, p: Pick<SearchParams, 'maxStops' | 'maxHours'>): boolean {
  if (o.segments.length === 0) return false;
  if (p.maxStops !== null && stopsOf(o) > p.maxStops) return false;
  if (p.maxHours !== null && legDuration(o.segments) > p.maxHours * 60) return false;
  return true;
}

/** Layovers of four hours or more that run past midnight. */
export function overnights(segments: Segment[]): number {
  let n = 0;
  segments.forEach((s, i) => {
    const prev = segments[i - 1];
    if (prev && minutesBetween(prev.arr, s.dep) >= OVERNIGHT_MIN && prev.arr.slice(0, 10) !== s.dep.slice(0, 10)) n++;
  });
  return n;
}

/**
 * The quickest trip seen on each route ("SLC>LIM"), across every date, among
 * those that pass the search's own limits. A route's cheapest trip is often a
 * slog: two days of layovers to save a little.
 */
export function fastestByRoute(
  routes: { from: string; to: string; options: FareOption[] }[],
  p: Pick<SearchParams, 'maxStops' | 'maxHours'>,
): Map<string, number> {
  const fastest = new Map<string, number>();
  for (const { from, to, options } of routes) {
    for (const o of options) {
      if (!passes(o, p)) continue;
      const k = `${from}>${to}`;
      const d = legDuration(o.segments);
      if (d < (fastest.get(k) ?? Infinity)) fastest.set(k, d);
    }
  }
  return fastest;
}

/** False for a very slow trip when the search hides those, which it does unless told not to. */
export function sensible(o: FareOption, fastest: number | undefined, p: Pick<SearchParams, 'hideSlow'>): boolean {
  if (p.hideSlow === false) return true;
  if (overnights(o.segments) > MAX_OVERNIGHTS) return false;
  return fastest === undefined || legDuration(o.segments) <= SLOW_FACTOR * fastest;
}
