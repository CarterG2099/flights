import {
  CLAIM_TIMEOUT_MS,
  DROP_ALERT_FRACTION,
  FRESH_MS,
  MAX_ATTEMPTS,
  SERPAPI_MONTHLY_CAP,
  WATCH_INTERVAL_MS,
} from './config';
import { buildItineraries } from './itinerary';
import { lookupKey, phase1, phase2 } from './plan';
import type { FareOption, Itinerary, Lookup, SearchParams } from './types';

export interface Notice {
  owner: string;
  title: string;
  body: string;
  url: string;
}

export interface SearchRow {
  id: string;
  owner: string;
  params: string;
  status: 'running' | 'done';
  phase: number;
  results: string | null;
  best_per_person: number | null;
  alerted_per_person: number | null;
  created_at: number;
  last_run_at: number | null;
}

export interface LookupResult {
  key: string;
  ok: boolean;
  source?: string;
  options?: FareOption[];
  /** Failed because Google listed no fares, rather than refusing or erroring. */
  noFares?: boolean;
}

const CHUNK = 50;

export function isoDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

export async function createSearch(db: D1Database, owner: string, p: SearchParams, now: number): Promise<{ id: string; notices: Notice[] }> {
  const id = crypto.randomUUID();
  await db
    .prepare("INSERT INTO searches (id, owner, params, status, phase, created_at) VALUES (?, ?, ?, 'running', 1, ?)")
    .bind(id, owner, JSON.stringify(p), now)
    .run();
  return { id, notices: await startRun(db, id, p, now) };
}

/** Starts a fresh run. Anything another search fetched recently is reused, so a run can finish without the scraper. */
export async function startRun(db: D1Database, id: string, p: SearchParams, now: number): Promise<Notice[]> {
  await db.batch([
    db.prepare('DELETE FROM search_lookups WHERE search_id = ?').bind(id),
    db.prepare("UPDATE searches SET status = 'running', phase = 1 WHERE id = ?").bind(id),
  ]);
  await planLookups(db, id, phase1(p, isoDay(now)), 1, now);
  return advance(db, id, now);
}

async function planLookups(db: D1Database, id: string, lookups: Lookup[], phase: number, now: number): Promise<void> {
  const stmts: D1PreparedStatement[] = [];
  for (const l of lookups) {
    const key = lookupKey(l);
    stmts.push(
      db.prepare('INSERT OR IGNORE INTO search_lookups (search_id, key, phase) VALUES (?, ?, ?)').bind(id, key, phase),
      db
        .prepare(
          `INSERT INTO lookups (key, params, status, queued_at, attempts) VALUES (?, ?, 'queued', ?, 0)
           ON CONFLICT (key) DO UPDATE SET status = 'queued', queued_at = excluded.queued_at, attempts = 0
           WHERE lookups.status IN ('done', 'failed') AND lookups.fetched_at < ?`,
        )
        .bind(key, JSON.stringify(l), now, now - FRESH_MS),
    );
  }
  for (let i = 0; i < stmts.length; i += CHUNK) await db.batch(stmts.slice(i, i + CHUNK));
}

/**
 * Moves a search forward once nothing it needs is still waiting: from the
 * first pass to the second, or from the last pass to finished results.
 */
export async function advance(db: D1Database, id: string, now: number): Promise<Notice[]> {
  for (;;) {
    const s = await getSearch(db, id);
    if (!s || s.status !== 'running') return [];
    const pending = await db
      .prepare(
        `SELECT COUNT(*) AS n FROM search_lookups sl JOIN lookups l ON l.key = sl.key
         WHERE sl.search_id = ? AND l.status IN ('queued', 'claimed')`,
      )
      .bind(id)
      .first<{ n: number }>();
    if (pending && pending.n > 0) return [];

    const p = JSON.parse(s.params) as SearchParams;
    const { lookups, results } = await loadResults(db, id);
    if (s.phase === 1) {
      const next = phase2(p, lookups, results, isoDay(now));
      if (next.length) {
        await db.prepare('UPDATE searches SET phase = 2 WHERE id = ?').bind(id).run();
        await planLookups(db, id, next, 2, now);
        continue;
      }
    }
    return finish(db, s, p, buildItineraries(p, lookups, results), now);
  }
}

async function finish(db: D1Database, s: SearchRow, p: SearchParams, trips: Itinerary[], now: number): Promise<Notice[]> {
  const best = trips.length ? Math.min(...trips.map((t) => t.perPerson)) : null;
  const notices: Notice[] = [];
  let alerted = s.alerted_per_person;
  const url = `/#/search/${s.id}`;

  if (s.last_run_at === null) {
    notices.push({
      owner: s.owner,
      title: `Results ready: ${p.name}`,
      body: best === null ? 'No flights matched. Try looser limits or more dates.' : `Cheapest is $${best} per person.`,
      url,
    });
    alerted = best;
  } else if (p.watch && best !== null) {
    const dropped = alerted === null || best <= alerted * (1 - DROP_ALERT_FRACTION);
    const hitTarget = p.targetPrice !== null && best <= p.targetPrice && (alerted === null || alerted > p.targetPrice);
    if (dropped || hitTarget) {
      const was = alerted === null ? '' : ` (was $${alerted})`;
      notices.push({ owner: s.owner, title: `Price drop: ${p.name}`, body: `Now $${best} per person${was}.`, url });
      alerted = best;
    }
  }

  await db
    .prepare(
      "UPDATE searches SET status = 'done', results = ?, best_per_person = ?, alerted_per_person = ?, last_run_at = ? WHERE id = ?",
    )
    .bind(JSON.stringify(trips), best, alerted, now, s.id)
    .run();
  return notices;
}

async function loadResults(db: D1Database, id: string): Promise<{ lookups: Lookup[]; results: Map<string, FareOption[]> }> {
  const rows = await db
    .prepare('SELECT l.key, l.params, l.result FROM search_lookups sl JOIN lookups l ON l.key = sl.key WHERE sl.search_id = ?')
    .bind(id)
    .all<{ key: string; params: string; result: string | null }>();
  const lookups: Lookup[] = [];
  const results = new Map<string, FareOption[]>();
  for (const r of rows.results) {
    lookups.push(JSON.parse(r.params) as Lookup);
    results.set(r.key, r.result ? (JSON.parse(r.result) as FareOption[]) : []);
  }
  return { lookups, results };
}

export async function getSearch(db: D1Database, id: string): Promise<SearchRow | null> {
  return db.prepare('SELECT * FROM searches WHERE id = ?').bind(id).first<SearchRow>();
}

export async function listSearches(db: D1Database): Promise<SearchRow[]> {
  const rows = await db
    .prepare(
      'SELECT id, owner, params, status, phase, best_per_person, created_at, last_run_at FROM searches ORDER BY created_at DESC',
    )
    .all<SearchRow>();
  return rows.results;
}

export async function progress(db: D1Database, id: string): Promise<{ done: number; total: number }> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN l.status IN ('done', 'failed') THEN 1 ELSE 0 END) AS done
       FROM search_lookups sl JOIN lookups l ON l.key = sl.key WHERE sl.search_id = ?`,
    )
    .bind(id)
    .first<{ total: number; done: number | null }>();
  return { done: row?.done ?? 0, total: row?.total ?? 0 };
}

export async function deleteSearch(db: D1Database, id: string): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM search_lookups WHERE search_id = ?').bind(id),
    db.prepare('DELETE FROM searches WHERE id = ?').bind(id),
  ]);
}

/**
 * Hands the scraper its next batch. Watches that are due are re-run first, so
 * their lookups join the queue in the same call.
 */
/** Whether the scraper has anything to do: lookups waiting (or held by a run that died), or a watched search due again. */
export async function hasWork(db: D1Database, now: number): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT EXISTS (SELECT 1 FROM lookups WHERE status = 'queued' OR (status = 'claimed' AND claimed_at < ?))
           OR EXISTS (SELECT 1 FROM searches WHERE status = 'done' AND json_extract(params, '$.watch') = 1 AND last_run_at < ?) AS work`,
    )
    .bind(now - CLAIM_TIMEOUT_MS, now - WATCH_INTERVAL_MS)
    .first<{ work: number }>();
  return row?.work === 1;
}

export async function claimWork(
  db: D1Database,
  limit: number,
  now: number,
): Promise<{ lookups: (Lookup & { key: string })[]; serpapiRemaining: number; notices: Notice[] }> {
  const notices: Notice[] = [];
  const due = await db
    .prepare(
      "SELECT id, params FROM searches WHERE status = 'done' AND json_extract(params, '$.watch') = 1 AND last_run_at < ?",
    )
    .bind(now - WATCH_INTERVAL_MS)
    .all<{ id: string; params: string }>();
  for (const s of due.results) notices.push(...(await startRun(db, s.id, JSON.parse(s.params) as SearchParams, now)));

  await db
    .prepare('DELETE FROM lookups WHERE fetched_at < ? AND key NOT IN (SELECT key FROM search_lookups)')
    .bind(now - 7 * 24 * 60 * 60 * 1000)
    .run();

  const rows = await db
    .prepare(
      `SELECT key, params FROM lookups
       WHERE status = 'queued' OR (status = 'claimed' AND claimed_at < ?)
       ORDER BY queued_at LIMIT ?`,
    )
    .bind(now - CLAIM_TIMEOUT_MS, limit)
    .all<{ key: string; params: string }>();
  const claims = rows.results.map((r) =>
    db.prepare("UPDATE lookups SET status = 'claimed', claimed_at = ? WHERE key = ?").bind(now, r.key),
  );
  for (let i = 0; i < claims.length; i += CHUNK) await db.batch(claims.slice(i, i + CHUNK));

  const used = await db
    .prepare('SELECT calls FROM serpapi_usage WHERE month = ?')
    .bind(isoDay(now).slice(0, 7))
    .first<{ calls: number }>();
  return {
    lookups: rows.results.map((r) => ({ key: r.key, ...(JSON.parse(r.params) as Lookup) })),
    serpapiRemaining: Math.max(0, SERPAPI_MONTHLY_CAP - (used?.calls ?? 0)),
    notices,
  };
}

/** Saves what the scraper found. A lookup that keeps failing is given up on so its searches can still finish. */
/**
 * SQL that is true when some lookup from `side` ('from' or 'to') of the lookup `ref`
 * has come back with fares: trips at that airport are sold.
 */
function sells(side: 'from' | 'to', ref: string): string {
  return `EXISTS (SELECT 1 FROM lookups d WHERE d.status = 'done' AND d.result <> '[]'
            AND json_extract(d.params, '$.${side}') = json_extract(${ref}.params, '$.${side}'))`;
}

/**
 * Whether an empty answer for this lookup looks like a hiccup: both its airports
 * have fares on other routes, so Google ought to be able to price this one too.
 */
async function suspicious(db: D1Database, key: string): Promise<boolean> {
  const row = await db
    .prepare(`SELECT ${sells('from', 'l')} AND ${sells('to', 'l')} AS s FROM lookups l WHERE l.key = ?`)
    .bind(key)
    .first<{ s: number }>();
  return row?.s === 1;
}

/**
 * Puts back in the queue the empty answers that now look suspicious, for searches
 * still running. Each still stops at MAX_ATTEMPTS tries in all.
 */
async function reopenSuspicious(db: D1Database, now: number): Promise<void> {
  await db
    .prepare(
      `UPDATE lookups SET status = 'queued', queued_at = ?, result = NULL, fetched_at = NULL
       WHERE status = 'failed' AND attempts < ?
         AND key IN (SELECT sl.key FROM search_lookups sl JOIN searches s ON s.id = sl.search_id WHERE s.status = 'running')
         AND ${sells('from', 'lookups')} AND ${sells('to', 'lookups')}`,
    )
    .bind(now, MAX_ATTEMPTS)
    .run();
}

export async function ingest(db: D1Database, results: LookupResult[], serpapiCalls: number, now: number): Promise<Notice[]> {
  const found = results.filter((r) => r.ok);
  const stmts: D1PreparedStatement[] = found.map((r) =>
    db
      .prepare("UPDATE lookups SET status = 'done', result = ?, source = ?, fetched_at = ?, claimed_at = NULL WHERE key = ?")
      .bind(JSON.stringify(r.options ?? []), r.source ?? null, now, r.key),
  );
  if (serpapiCalls > 0) {
    stmts.push(
      db
        .prepare(
          'INSERT INTO serpapi_usage (month, calls) VALUES (?, ?) ON CONFLICT (month) DO UPDATE SET calls = calls + excluded.calls',
        )
        .bind(isoDay(now).slice(0, 7), serpapiCalls),
    );
  }
  for (let i = 0; i < stmts.length; i += CHUNK) await db.batch(stmts.slice(i, i + CHUNK));

  // After the fares above are saved, so they count when judging the empty answers.
  const failures: D1PreparedStatement[] = [];
  for (const r of results.filter((x) => !x.ok)) {
    // An empty answer that doesn't look like a hiccup is taken at its word; anything else gets three tries.
    const tries = r.noFares === true && !(await suspicious(db, r.key)) ? 1 : MAX_ATTEMPTS;
    failures.push(
      db
        .prepare(
          `UPDATE lookups SET attempts = attempts + 1, claimed_at = NULL, queued_at = ?,
             status = CASE WHEN attempts + 1 >= ? THEN 'failed' ELSE 'queued' END,
             result = CASE WHEN attempts + 1 >= ? THEN '[]' ELSE result END,
             fetched_at = CASE WHEN attempts + 1 >= ? THEN ? ELSE fetched_at END
           WHERE key = ?`,
        )
        // A retry waits behind everything else, so one stubborn lookup can't head every batch.
        .bind(now, tries, tries, tries, now, r.key),
    );
  }
  for (let i = 0; i < failures.length; i += CHUNK) await db.batch(failures.slice(i, i + CHUNK));
  if (found.some((r) => (r.options ?? []).length > 0)) await reopenSuspicious(db, now);

  const touched = new Set<string>();
  for (let i = 0; i < results.length; i += CHUNK) {
    const keys = results.slice(i, i + CHUNK).map((r) => r.key);
    const rows = await db
      .prepare(`SELECT DISTINCT search_id FROM search_lookups WHERE key IN (${keys.map(() => '?').join(',')})`)
      .bind(...keys)
      .all<{ search_id: string }>();
    for (const r of rows.results) touched.add(r.search_id);
  }
  const notices: Notice[] = [];
  for (const id of touched) notices.push(...(await advance(db, id, now)));
  return notices;
}
