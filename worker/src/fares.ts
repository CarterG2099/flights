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
