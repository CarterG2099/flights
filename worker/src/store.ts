import {
  CLAIM_TIMEOUT_MS,
  DROP_ALERT_FRACTION,
  FLIGHTS_HOME_TOP,
  FRESH_MS,
  MAX_ATTEMPTS,
  RECHECK_BUSY_LIMIT,
  RECHECK_COOLDOWN_MS,
  RECHECK_TOP,
  SERPAPI_MONTHLY_CAP,
  WATCH_INTERVAL_MS,
} from './config';
import { buildItineraries, upgradeTrip } from './itinerary';
import { afterScouting, lookupKey, paidLookup, phase0, phase1, phase2, returnLookup, scouts, southwestLookup } from './plan';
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
  last_recheck_at: number | null;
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
/**
 * New settings for a search: what it found before no longer applies, so it
 * starts over as if new, with its results, the price its alerts compare
 * against, and its last run cleared, and says "Results ready" again when done.
 */
export async function editSearch(db: D1Database, id: string, p: SearchParams, now: number): Promise<Notice[]> {
  await db
    .prepare(
      'UPDATE searches SET params = ?, results = NULL, best_per_person = NULL, alerted_per_person = NULL, last_run_at = NULL, last_recheck_at = NULL WHERE id = ?',
    )
    .bind(JSON.stringify(p), id)
    .run();
  return startRun(db, id, p, now);
}

export async function startRun(db: D1Database, id: string, p: SearchParams, now: number): Promise<Notice[]> {
  const scouting = scouts(p) !== null;
  await db.batch([
    db.prepare('DELETE FROM search_lookups WHERE search_id = ?').bind(id),
    db.prepare("UPDATE searches SET status = 'running', phase = ? WHERE id = ?").bind(scouting ? 0 : 1, id),
  ]);
  if (scouting) await planLookups(db, id, phase0(p, isoDay(now)), 0, now);
  else await planLookups(db, id, phase1(p, isoDay(now)), 1, now);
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
    const { lookups, results, fetchedAt } = await loadResults(db, id);
    if (s.phase === 0) {
      await db.prepare('UPDATE searches SET phase = 1 WHERE id = ?').bind(id).run();
      await planLookups(db, id, afterScouting(p, lookups, results, isoDay(now)), 1, now);
      continue;
    }
    if (s.phase === 1) {
      const next = phase2(p, lookups, results, isoDay(now));
      if (next.length) {
        await db.prepare('UPDATE searches SET phase = 2 WHERE id = ?').bind(id).run();
        await planLookups(db, id, next, 2, now);
        continue;
      }
    }
    const trips = buildItineraries(p, lookups, results, fetchedAt);
    if (s.phase < 3) {
      // Last, the flights home for the trips worth showing; then the results are built again with them.
      const homeward = trips
        .slice(0, FLIGHTS_HOME_TOP)
        .flatMap((t) => t.parts)
        .flatMap((x) => (x.kind === 'paid' && x.ret !== null && x.returnSegments === null ? [returnLookup(paidLookup(p, x), x.segments)] : []));
      const already = new Set(lookups.map(lookupKey));
      const next = homeward.filter((l) => !already.has(lookupKey(l)));
      if (next.length) {
        await db.prepare('UPDATE searches SET phase = 3 WHERE id = ?').bind(id).run();
        await planLookups(db, id, next, 3, now);
        continue;
      }
    }
    return finish(db, s, p, trips, now);
  }
}

async function finish(db: D1Database, s: SearchRow, p: SearchParams, trips: Itinerary[], now: number): Promise<Notice[]> {
  const cheapest = (ts: Itinerary[]) => (ts.length ? Math.min(...ts.map((t) => t.perPerson)) : null);
  const best = cheapest(trips);
  // Standby the whole way is always free, so alerts follow the cheapest trip with a ticket to buy.
  const ticketBest = cheapest(trips.filter((t) => t.parts.some((x) => x.kind === 'paid')));
  const notices: Notice[] = [];
  let alerted = s.alerted_per_person;
  const url = `/#/search/${s.id}`;

  if (s.last_run_at === null) {
    const free = best !== null && (ticketBest === null || best < ticketBest) ? ' Standby the whole way is free.' : '';
    notices.push({
      owner: s.owner,
      title: `Results ready: ${p.name}`,
      body: best === null
        ? 'No flights matched. Try looser limits or more dates.'
        : ticketBest === null
          ? 'Only standby the whole way, which is free.'
          : `Cheapest is $${ticketBest} per person.${free}`,
      url,
    });
    alerted = ticketBest;
  } else if (p.watch && ticketBest !== null) {
    const dropped = alerted === null || ticketBest <= alerted * (1 - DROP_ALERT_FRACTION);
    const hitTarget = p.targetPrice !== null && ticketBest <= p.targetPrice && (alerted === null || alerted > p.targetPrice);
    if (dropped || hitTarget) {
      const was = alerted === null ? '' : ` (was $${alerted})`;
      notices.push({ owner: s.owner, title: `Price drop: ${p.name}`, body: `Now $${ticketBest} per person${was}.`, url });
      alerted = ticketBest;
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

async function loadResults(
  db: D1Database,
  id: string,
): Promise<{ lookups: Lookup[]; results: Map<string, FareOption[]>; fetchedAt: Map<string, number> }> {
  const rows = await db
    .prepare('SELECT l.key, l.params, l.status, l.result, l.fetched_at FROM search_lookups sl JOIN lookups l ON l.key = sl.key WHERE sl.search_id = ?')
    .bind(id)
    .all<{ key: string; params: string; status: string; result: string | null; fetched_at: number | null }>();
  const lookups: Lookup[] = [];
  const results = new Map<string, FareOption[]>();
  const fetchedAt = new Map<string, number>();
  for (const r of rows.results) {
    lookups.push(JSON.parse(r.params) as Lookup);
    // Only answers go in: a lookup that failed is unknown, not empty.
    if (r.status === 'done') results.set(r.key, r.result ? (JSON.parse(r.result) as FareOption[]) : []);
    if (r.fetched_at !== null) fetchedAt.set(r.key, r.fetched_at);
  }
  return { lookups, results, fetchedAt };
}

/**
 * Rechecks the prices of a finished search's best few trips, and the Southwest
 * schedules they rest on, when someone opens it, so what they see isn't hours
 * old. Only fetches older than FRESH_MS go back in the queue. Returns how many.
 */
export async function recheck(db: D1Database, id: string, now: number): Promise<{ queued: number; notices: Notice[] }> {
  const none = { queued: 0, notices: [] };
  const s = await getSearch(db, id);
  if (!s || s.status !== 'done' || !s.results) return none;
  if (s.last_recheck_at !== null && now - s.last_recheck_at < RECHECK_COOLDOWN_MS) return none;
  const busy = await db.prepare("SELECT COUNT(*) AS n FROM lookups WHERE status IN ('queued', 'claimed')").first<{ n: number }>();
  if ((busy?.n ?? 0) > RECHECK_BUSY_LIMIT) return none;

  const p = JSON.parse(s.params) as SearchParams;
  const wanted: Lookup[] = [];
  for (const t of (JSON.parse(s.results) as Itinerary[]).slice(0, RECHECK_TOP)) {
    for (const x of upgradeTrip(p, t).parts) {
      if (x.kind === 'paid') {
        wanted.push(paidLookup(p, x));
        if (x.ret) wanted.push(returnLookup(paidLookup(p, x), x.segments));
      } else {
        wanted.push(southwestLookup(p, x.from, x.to, x.out.date));
        if (x.back) wanted.push(southwestLookup(p, x.to, x.from, x.back.date));
      }
    }
  }
  const today = isoDay(now);
  const keys = [...new Set(wanted.filter((l) => l.date >= today).map(lookupKey))];
  const stale = new Set<string>();
  if (keys.length) {
    const rows = await db
      .prepare(`SELECT key FROM lookups WHERE key IN (${keys.map(() => '?').join(',')}) AND status IN ('done', 'failed') AND fetched_at < ?`)
      .bind(...keys, now - FRESH_MS)
      .all<{ key: string }>();
    for (const r of rows.results) stale.add(r.key);
  }
  const lookups = dedupeByKey(wanted.filter((l) => stale.has(lookupKey(l))));
  if (!lookups.length) {
    await db.prepare('UPDATE searches SET last_recheck_at = ? WHERE id = ?').bind(now, id).run();
    return none;
  }
  // The second pass's place in the flow: once these are in, the results are rebuilt, and a watch can alert.
  await db.prepare("UPDATE searches SET status = 'running', phase = 2, last_recheck_at = ? WHERE id = ?").bind(now, id).run();
  await planLookups(db, id, lookups, 2, now);
  return { queued: lookups.length, notices: await advance(db, id, now) };
}

/** The fare lookup a trip came from. */
function dedupeByKey(ls: Lookup[]): Lookup[] {
  return [...new Map(ls.map((l) => [lookupKey(l), l])).values()];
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

/** How far a search has got, and how many of its lookups failed for good (Google blocked or errored every try). */
export async function progress(db: D1Database, id: string): Promise<{ done: number; total: number; failed: number }> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN l.status IN ('done', 'failed') THEN 1 ELSE 0 END) AS done,
         SUM(CASE WHEN l.status = 'failed' THEN 1 ELSE 0 END) AS failed
       FROM search_lookups sl JOIN lookups l ON l.key = sl.key WHERE sl.search_id = ?`,
    )
    .bind(id)
    .first<{ total: number; done: number | null; failed: number | null }>();
  return { done: row?.done ?? 0, total: row?.total ?? 0, failed: row?.failed ?? 0 };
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
  /** Only hand out lookups queued at least this long ago: the backup scraper leaves fresh work to the main one. */
  waitedMs = 0,
): Promise<{ lookups: (Lookup & { key: string })[]; serpapiRemaining: number; notices: Notice[] }> {
  const notices: Notice[] = [];
  // Several scrapers claim at once, so each step below takes its rows in one statement:
  // a watch that is due, or a lookup, goes to whichever scraper gets there first.
  const due = await db
    .prepare(
      `UPDATE searches SET status = 'running'
       WHERE status = 'done' AND json_extract(params, '$.watch') = 1 AND last_run_at < ?
       RETURNING id, params`,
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
      `UPDATE lookups SET status = 'claimed', claimed_at = ?1
       WHERE key IN (
         SELECT key FROM lookups
         WHERE (status = 'queued' AND queued_at <= ?4) OR (status = 'claimed' AND claimed_at < ?2)
         ORDER BY queued_at LIMIT ?3
       )
       RETURNING key, params, queued_at`,
    )
    .bind(now, now - CLAIM_TIMEOUT_MS, limit, waitedMs > 0 ? now - waitedMs : Number.MAX_SAFE_INTEGER)
    .all<{ key: string; params: string; queued_at: number }>();
  rows.results.sort((a, b) => a.queued_at - b.queued_at);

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
export async function ingest(db: D1Database, results: LookupResult[], serpapiCalls: number, now: number): Promise<Notice[]> {
  // A page listing no flights is an answer too, just an empty one; the scraper only says so when it trusts it.
  const found = results.filter((r) => r.ok || r.noFares === true);
  const stmts: D1PreparedStatement[] = found.map((r) =>
    db
      .prepare("UPDATE lookups SET status = 'done', result = ?, source = ?, fetched_at = ?, claimed_at = NULL WHERE key = ?")
      .bind(JSON.stringify(r.ok ? (r.options ?? []) : []), r.source ?? 'scraper', now, r.key),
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

  const failures: D1PreparedStatement[] = [];
  for (const r of results.filter((x) => !x.ok && x.noFares !== true)) {
    // Errors and blocks often clear up, so they get a few tries before the lookup is given up as unknown.
    const tries = MAX_ATTEMPTS;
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
