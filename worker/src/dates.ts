import { MAX_PAIRS_PER_ROUTE, MAX_SAMPLES, PHASE1_BUDGET } from './config';
import type { DateRule, SearchParams } from './types';

export interface DatePair {
  depart: string;
  ret: string | null;
}

export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

/** 0 is Sunday, as in Date.getUTCDay(). */
export function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** Every date a rule allows, in order. */
export function datesFor(rule: DateRule): string[] {
  let all: string[] = [];
  if (rule.mode === 'exact') {
    for (let i = -rule.flex; i <= rule.flex; i++) all.push(addDays(rule.date, i));
  } else if (rule.mode === 'range') {
    for (let d = rule.start; d <= rule.end; d = addDays(d, 1)) all.push(d);
  } else {
    for (const m of [...rule.months].sort()) {
      for (let d = `${m}-01`; d.startsWith(m); d = addDays(d, 1)) all.push(d);
    }
  }
  if (rule.weekdays.length) all = all.filter((d) => rule.weekdays.includes(weekday(d)));
  return all;
}

/**
 * Every leave/return pair the search allows from today on, by leave date then
 * return date. A return is at least one night after leaving, and inside the
 * nights range when one is set.
 */
export function datePairs(p: SearchParams, today: string): DatePair[] {
  const leaves = datesFor(p.leave).filter((d) => d >= today);
  if (p.ret === null) return leaves.map((depart) => ({ depart, ret: null }));
  const rets = datesFor(p.ret);
  const out: DatePair[] = [];
  for (const depart of leaves) for (const ret of rets) if (nightsAllowed(p, depart, ret)) out.push({ depart, ret });
  return out;
}

/** Whether leaving on `depart` and coming back on `ret` fits the search's nights. */
export function nightsAllowed(p: SearchParams, depart: string, ret: string): boolean {
  const n = daysBetween(depart, ret);
  if (n < 1) return false;
  if (p.minNights !== null && n < p.minNights) return false;
  if (p.maxNights !== null && n > p.maxNights) return false;
  return true;
}

/**
 * `k` items spread evenly through the list, always including the middle one
 * when `k` is 1. That middle is the exact date pair for "Apr 10 ± 2".
 */
export function spread<T>(xs: T[], k: number): T[] {
  if (xs.length <= k) return xs;
  const out: T[] = [];
  for (let i = 0; i < k; i++) out.push(xs[Math.floor(((i + 0.5) * xs.length) / k)]!);
  return out;
}

/**
 * How many date pairs the first pass tries on every route: up to three when
 * the search is small, down to one when there are so many routes that
 * sampling more would blow the budget.
 */
export function samplesPerRoute(pairs: number, routes: number): number {
  if (pairs === 0) return 0;
  const affordable = Math.max(1, Math.floor(PHASE1_BUDGET / Math.max(routes, 1)));
  return Math.min(MAX_SAMPLES, pairs, affordable);
}

/** The pairs the second pass checks on each of the cheapest routes. */
export function refinePairs(p: SearchParams, today: string): DatePair[] {
  return spread(datePairs(p, today), MAX_PAIRS_PER_ROUTE);
}
