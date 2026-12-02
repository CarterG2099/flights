import raw from '../public/airports.json';

/** public/airports.json, built by scripts/airports.mjs. The page searches the same file. */
export interface PlacesData {
  /** Code to [name, city, the state or country it's in]. */
  airports: Record<string, [string, string, string]>;
  /** 'anywhere', 'continent:EU', 'country:IT', 'state:US-UT'. */
  places: Record<string, { name: string; kind: string; in?: string; aliases?: string[]; airports: string[] }>;
}

export const DATA = raw as unknown as PlacesData;

/**
 * A pick is an airport code ("slc" → "SLC") or a known place key. Codes the
 * data doesn't list are still allowed, since its "scheduled service" flag
 * misses a few real airports. Null means it's neither.
 */
export function normalizePick(v: unknown): string | null {
  const s = String(v).trim();
  if (/^[A-Za-z]{3}$/.test(s)) return s.toUpperCase();
  return Object.hasOwn(DATA.places, s) ? s : null;
}

/** Every airport the picks cover, once each, in pick order. */
export function expand(picks: string[]): string[] {
  const out = new Set<string>();
  for (const p of picks) for (const a of DATA.places[p]?.airports ?? [p]) out.add(a);
  return [...out];
}

export function pickName(pick: string): string {
  return DATA.places[pick]?.name ?? pick;
}
