import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { CLAIM_TIMEOUT_MS, FLIGHTS_HOME_TOP, FRESH_MS, MAX_ATTEMPTS, RECHECK_BUSY_LIMIT, RECHECK_COOLDOWN_MS, RECHECK_TOP, SERPAPI_MONTHLY_CAP, WATCH_INTERVAL_MS } from '../src/config';
import { claimWork, createSearch, deleteSearch, getSearch, ingest, progress, recheck, type LookupResult } from '../src/store';
import type { FareOption, Itinerary, Lookup } from '../src/types';
import { exact, nonstop, params, southwest } from './fixtures';

const T0 = Date.parse('2027-01-01T12:00:00Z');
const OWNER = 'carter@example.com';

beforeEach(async () => {
  await env.DB.batch(
    ['searches', 'search_lookups', 'lookups', 'push_subscriptions', 'serpapi_usage'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
});

/** The flights home for any trip: back at the hub at noon on the return date. */
function homeward(l: Lookup): FareOption[] {
  return [nonstop(1, l.to, l.from, `${l.ret}T08:00`, 240)];
}

/**
 * Stands in for the scraper: claims a batch and answers every lookup with
 * `answer`. Like the real one, it keeps going for the flights home a search
 * asks for last, answering those with `homeward`.
 */
async function scrape(now: number, answer: (l: Lookup) => FareOption[] | null, serpapiCalls = 0) {
  const respond = (ls: (Lookup & { key: string })[], with_: (l: Lookup) => FareOption[] | null): LookupResult[] =>
    ls.map((l) => {
      const options = with_(l);
      return options === null ? { key: l.key, ok: false } : { key: l.key, ok: true, source: 'scraper', options };
    });
  const work = await claimWork(env.DB, 500, now);
  const notices = [...work.notices, ...(await ingest(env.DB, respond(work.lookups, answer), serpapiCalls, now))];
  for (;;) {
    const queued = await env.DB.prepare("SELECT COUNT(*) AS n FROM lookups WHERE status = 'queued' AND json_extract(params, '$.kind') = 'back'").first<{ n: number }>();
    if (!queued?.n) break;
    const more = await claimWork(env.DB, 500, now);
    notices.push(...more.notices, ...(await ingest(env.DB, respond(more.lookups, homeward), 0, now)));
  }
  return { work, notices };
}

/** Fares for the Manchester example: SLC is expensive, Denver is cheap, Southwest flies SLC<->DEN every day. */
function manchester(denPrice = 600) {
  return (l: Lookup): FareOption[] => {
    if (l.airline === 'WN') {
      return [southwest(l.from, l.to, `${l.date}T07:00`, `${l.date}T08:30`)];
    }
    const price = l.from === 'DEN' ? denPrice : 1400;
    return [nonstop(price, l.from, l.to, `${l.date}T16:00`)];
  };
}

async function results(id: string): Promise<Itinerary[]> {
  const s = await getSearch(env.DB, id);
  return JSON.parse(s!.results ?? '[]') as Itinerary[];
}

describe('a search from start to finish', () => {
  it('scouts from two airports first when it starts from many, then fills in only where there are fares', async () => {
    const p = params({ hubs: ['DEN', 'LAX', 'PHX'], destinations: ['LIM', 'BAQ'] });
    const { id } = await createSearch(env.DB, OWNER, p, T0);
    expect((await getSearch(env.DB, id))!.phase).toBe(0);

    const scouted = await scrape(T0, (l) => (l.to === 'LIM' ? [nonstop(700, l.from, l.to, `${l.date}T16:00`)] : []));
    expect(scouted.work.lookups.map((l) => `${l.from}>${l.to}`).sort()).toEqual(['LAX>BAQ', 'LAX>LIM', 'SLC>BAQ', 'SLC>LIM']);
    expect((await getSearch(env.DB, id))!.phase).toBe(1);

    const rest = await claimWork(env.DB, 500, T0);
    expect(rest.lookups.map((l) => `${l.from}>${l.to}`).sort()).toEqual(['DEN>LIM', 'PHX>LIM']);
  });

  it('still checks a place every scout was blocked from, instead of deciding it has no flights', async () => {
    const p = params({ hubs: ['DEN', 'LAX', 'PHX'], destinations: ['LIM', 'BAQ'] });
    const { id } = await createSearch(env.DB, OWNER, p, T0);
    // Google blocks every try at Barranquilla (BAQ) while scouting; Lima answers.
    while ((await getSearch(env.DB, id))!.phase === 0) {
      const work = await claimWork(env.DB, 500, T0);
      await ingest(env.DB, work.lookups.map((l) => (l.to === 'BAQ' ? { key: l.key, ok: false } : { key: l.key, ok: true, source: 'scraper', options: [nonstop(700, l.from, l.to, `${l.date}T16:00`)] })), 0, T0);
    }
    const rest = await claimWork(env.DB, 500, T0);
    expect(rest.lookups.map((l) => `${l.from}>${l.to}`).sort()).toEqual(['DEN>BAQ', 'DEN>LIM', 'PHX>BAQ', 'PHX>LIM']);
    expect((await progress(env.DB, id)).failed).toBe(2);
  });


  it('samples dates, then the rest and Southwest schedules, then ranks the buddy trip first', async () => {
    const { id, notices: atStart } = await createSearch(env.DB, OWNER, params({ leave: exact('2027-04-10', 2) }), T0);
    expect(atStart).toEqual([]);
    expect((await getSearch(env.DB, id))!.phase).toBe(1);

    const first = await scrape(T0, manchester());
    // Three sample leave dates (the 8th, 10th, and 12th) on each of the two routes.
    expect(first.work.lookups.map((l) => `${l.from}>${l.to}@${l.date}`).sort()).toEqual([
      'DEN>MAN@2027-04-08', 'DEN>MAN@2027-04-10', 'DEN>MAN@2027-04-12',
      'SLC>MAN@2027-04-08', 'SLC>MAN@2027-04-10', 'SLC>MAN@2027-04-12',
    ]);
    expect(first.notices).toEqual([]);
    expect((await getSearch(env.DB, id))!.phase).toBe(2);

    const second = await scrape(T0, manchester());
    expect(second.work.lookups.some((l) => l.airline === 'WN')).toBe(true);
    expect(second.work.lookups.filter((l) => l.airline === null).map((l) => l.date).sort()).toEqual([
      '2027-04-09', '2027-04-09', '2027-04-11', '2027-04-11',
    ]);
    expect(second.notices).toEqual([
      { owner: OWNER, title: 'Results ready: Test', body: 'Cheapest is $600 per person.', url: `/#/search/${id}` },
    ]);

    const s = await getSearch(env.DB, id);
    expect(s).toMatchObject({ status: 'done', best_per_person: 600, alerted_per_person: 600, last_run_at: T0 });
    const [best] = await results(id);
    expect(best).toMatchObject({ kind: 'buddy', placement: 'first', from: 'SLC', total: 1200, savings: 1600, fetchedAt: T0 });
    expect(best!.parts.map((x) => `${x.kind} ${x.from}>${x.to}`)).toEqual(['standby SLC>DEN', 'paid DEN>MAN']);
    expect(await progress(env.DB, id)).toEqual({ done: expect.any(Number), total: expect.any(Number), failed: 0 });
    const pr = await progress(env.DB, id);
    expect(pr.done).toBe(pr.total);
  });

  it('fetches the flights home last, for the trips worth showing, and skips that on one-way trips', async () => {
    const { id } = await createSearch(env.DB, OWNER, params({ buddyPass: false }), T0);
    const fare = await claimWork(env.DB, 500, T0);
    await ingest(env.DB, fare.lookups.map((l) => ({ key: l.key, ok: true, source: 'scraper', options: [nonstop(900, l.from, l.to, `${l.date}T09:00`)] })), 0, T0);
    expect(await getSearch(env.DB, id)).toMatchObject({ status: 'running', phase: 3 });
    const home = await claimWork(env.DB, 500, T0);
    expect(home.lookups).toMatchObject([{ kind: 'back', from: 'SLC', to: 'MAN', via: 'DL100' }]);
    await ingest(env.DB, home.lookups.map((l) => ({ key: l.key, ok: true, source: 'scraper', options: homeward(l) })), 0, T0);
    expect((await getSearch(env.DB, id))!.status).toBe('done');
    expect((await results(id))[0]!.returnSegments).toMatchObject([{ from: 'MAN', to: 'SLC', arr: '2027-04-20T12:00' }]);

    const oneWay = await createSearch(env.DB, OWNER, params({ buddyPass: false, tripType: 'ow', ret: null, leave: exact('2027-05-01') }), T0);
    const ow = await claimWork(env.DB, 500, T0);
    await ingest(env.DB, ow.lookups.map((l) => ({ key: l.key, ok: true, source: 'scraper', options: [nonstop(500, l.from, l.to, `${l.date}T09:00`)] })), 0, T0);
    expect((await getSearch(env.DB, oneWay.id))!.status).toBe('done');
  });

  it('fetches the flights home only for the 30 cheapest trips, and keeps up to 100', async () => {
    const places = Array.from({ length: 40 }, (_, i) => `A${String(i).padStart(2, '0')}`);
    const { id } = await createSearch(env.DB, OWNER, params({ buddyPass: false, destinations: places, destinationPicks: places }), T0);
    const fares = await claimWork(env.DB, 500, T0);
    expect(fares.lookups).toHaveLength(40);
    await ingest(env.DB, fares.lookups.map((l) => ({ key: l.key, ok: true, source: 'scraper', options: [nonstop(100 + Number(l.to.slice(1)), l.from, l.to, `${l.date}T09:00`)] })), 0, T0);
    const home = await claimWork(env.DB, 500, T0);
    expect(home.lookups.map((l) => l.to).sort()).toEqual(places.slice(0, FLIGHTS_HOME_TOP));
    await ingest(env.DB, home.lookups.map((l) => ({ key: l.key, ok: true, source: 'scraper', options: homeward(l) })), 0, T0);
    const shown = await results(id);
    expect(shown).toHaveLength(40);
    expect(shown.filter((t) => t.returnSegments !== null)).toHaveLength(FLIGHTS_HOME_TOP);
  });

  it('finishes without the flights home when Google will not show them', async () => {
    const { id } = await createSearch(env.DB, OWNER, params({ buddyPass: false }), T0);
    await scrape(T0, () => [nonstop(900, 'SLC', 'MAN', '2027-04-10T09:00')]);
    // The scrape helper answered the flights home; a search whose return lookup fails still finishes.
    const { id: other } = await createSearch(env.DB, OWNER, params({ buddyPass: false, leave: exact('2027-06-01'), ret: exact('2027-06-10') }), T0);
    const fare = await claimWork(env.DB, 500, T0);
    await ingest(env.DB, fare.lookups.map((l) => ({ key: l.key, ok: true, source: 'scraper', options: [nonstop(900, l.from, l.to, `${l.date}T09:00`)] })), 0, T0);
    const home = await claimWork(env.DB, 500, T0);
    await ingest(env.DB, home.lookups.map((l) => ({ key: l.key, ok: false, noFares: true })), 0, T0);
    expect((await getSearch(env.DB, other))!.status).toBe('done');
    expect((await results(other))[0]).toMatchObject({ total: 1800, returnSegments: null });
    expect((await getSearch(env.DB, id))!.status).toBe('done');
  });

  it('reuses fares another search fetched recently and finishes without the scraper', async () => {
    await createSearch(env.DB, OWNER, params(), T0);
    await scrape(T0, manchester());
    await scrape(T0, manchester());

    const again = await createSearch(env.DB, 'mom@example.com', params({ name: 'Mom' }), T0 + 60_000);
    expect(again.notices).toHaveLength(1);
    expect(again.notices[0]!.owner).toBe('mom@example.com');
    expect((await getSearch(env.DB, again.id))!.status).toBe('done');
    expect((await claimWork(env.DB, 500, T0 + 60_000)).lookups).toEqual([]);
  });

  it('gives up on a lookup after three failures so the search still finishes', async () => {
    const { id } = await createSearch(env.DB, OWNER, params({ buddyPass: false }), T0);
    for (let i = 0; i < 2; i++) {
      await scrape(T0, () => null);
      expect((await getSearch(env.DB, id))!.status).toBe('running');
    }
    const last = await scrape(T0, () => null);
    expect(last.notices[0]!.body).toBe('No flights matched. Try looser limits or more dates.');
    expect((await getSearch(env.DB, id))!.status).toBe('done');
  });

  describe('a route Google lists no fares for', () => {
    // SLC and BOI to MAN and LHR: four routes, one date each.
    const twoByTwo = () => params({ buddyPass: false, origins: ['SLC', 'BOI'], destinations: ['MAN', 'LHR'] });
    type Row = { status: string; attempts: number; result: string | null; fetched_at: number | null };
    const row = async (key: string) => (await env.DB.prepare('SELECT status, attempts, result, fetched_at FROM lookups WHERE key = ?').bind(key).first<Row>())!;

    /** Claims everything once and returns a key per route, e.g. `keys['SLC>MAN']`. */
    async function claimAll(now = T0): Promise<Record<string, string>> {
      const keys: Record<string, string> = {};
      for (const l of (await claimWork(env.DB, 500, now)).lookups) keys[`${l.from}>${l.to}`] = l.key;
      return keys;
    }
    const fares = (key: string, from: string, to: string): LookupResult => ({ key, ok: true, source: 'scraper', options: [nonstop(900, from, to, '2027-04-10T12:00')] });
    const empty = (key: string): LookupResult => ({ key, ok: false, noFares: true });

    it('is recorded at once as an answer, no flights, not as a failure', async () => {
      const { id } = await createSearch(env.DB, OWNER, twoByTwo(), T0);
      const k = await claimAll();
      await ingest(env.DB, [fares(k['SLC>MAN']!, 'SLC', 'MAN'), fares(k['BOI>LHR']!, 'BOI', 'LHR')], 0, T0);
      await ingest(env.DB, [empty(k['SLC>LHR']!)], 0, T0 + 1000);
      expect(await row(k['SLC>LHR']!)).toMatchObject({ status: 'done', attempts: 0, result: '[]', fetched_at: T0 + 1000 });
      // Later fares elsewhere don't send it back for another try.
      await ingest(env.DB, [fares(k['BOI>MAN']!, 'BOI', 'MAN')], 0, T0 + 2000);
      expect((await row(k['SLC>LHR']!)).status).toBe('done');
      expect((await progress(env.DB, id)).failed).toBe(0);
    });

    it('counts a lookup Google blocked every time as failed, not as no flights', async () => {
      const { id } = await createSearch(env.DB, OWNER, twoByTwo(), T0);
      const k = await claimAll();
      for (let i = 0; i < MAX_ATTEMPTS; i++) {
        await ingest(env.DB, [{ key: k['SLC>LHR']!, ok: false }], 0, T0 + i);
        if (i < MAX_ATTEMPTS - 1) await claimWork(env.DB, 500, T0 + i);
      }
      expect(await row(k['SLC>LHR']!)).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS });
      expect((await progress(env.DB, id)).failed).toBe(1);
    });

    it('keeps three tries for other failures, such as an error page from Google', async () => {
      await createSearch(env.DB, OWNER, twoByTwo(), T0);
      const k = await claimAll();
      await ingest(env.DB, [{ key: k['BOI>MAN']!, ok: false }], 0, T0);
      expect(await row(k['BOI>MAN']!)).toMatchObject({ status: 'queued', attempts: 1 });
    });
  });

  it('sends a failed lookup to the back of the queue, so the next run starts on fresh ones', async () => {
    await createSearch(env.DB, OWNER, params({ buddyPass: false, destinations: ['MAN', 'LHR', 'CDG'] }), T0);
    const first = await claimWork(env.DB, 1, T0);
    await ingest(env.DB, [{ key: first.lookups[0]!.key, ok: false }], 0, T0 + 1000);
    const next = await claimWork(env.DB, 3, T0 + 2000);
    expect(next.lookups.map((l) => l.key)).toHaveLength(3);
    expect(next.lookups[2]!.key).toBe(first.lookups[0]!.key);
  });

  it('hands a claimed lookup out again only after the claim times out', async () => {
    await createSearch(env.DB, OWNER, params({ buddyPass: false }), T0);
    expect((await claimWork(env.DB, 500, T0)).lookups).toHaveLength(1);
    expect((await claimWork(env.DB, 500, T0 + CLAIM_TIMEOUT_MS - 1)).lookups).toHaveLength(0);
    expect((await claimWork(env.DB, 500, T0 + CLAIM_TIMEOUT_MS + 1)).lookups).toHaveLength(1);
  });

  it('respects the batch size', async () => {
    await createSearch(env.DB, OWNER, params({ destinations: ['MAN', 'LHR', 'CDG'] }), T0);
    expect((await claimWork(env.DB, 2, T0)).lookups).toHaveLength(2);
    expect((await claimWork(env.DB, 2, T0)).lookups).toHaveLength(2);
    expect((await claimWork(env.DB, 2, T0)).lookups).toHaveLength(2);
    expect((await claimWork(env.DB, 2, T0)).lookups).toHaveLength(0);
  });

  it('deletes a search and the record of what it needed', async () => {
    const { id } = await createSearch(env.DB, OWNER, params(), T0);
    await deleteSearch(env.DB, id);
    expect(await getSearch(env.DB, id)).toBeNull();
    expect(await progress(env.DB, id)).toEqual({ done: 0, total: 0, failed: 0 });
  });
});

describe('watches', () => {
  async function watched(target: number | null = null) {
    const { id } = await createSearch(env.DB, OWNER, params({ watch: true, buddyPass: false, targetPrice: target }), T0);
    await scrape(T0, () => [nonstop(1000, 'SLC', 'MAN', '2027-04-10T09:00')]);
    return id;
  }
  const later = T0 + WATCH_INTERVAL_MS + 1;
  const priced = (price: number) => () => [nonstop(price, 'SLC', 'MAN', '2027-04-10T09:00')];

  it('does not re-run before the interval', async () => {
    await watched();
    expect((await claimWork(env.DB, 500, T0 + WATCH_INTERVAL_MS - 1)).lookups).toEqual([]);
  });

  it('re-runs when due and alerts on a drop of at least 5%', async () => {
    const id = await watched();
    const { notices } = await scrape(later, priced(950));
    expect(notices).toEqual([
      { owner: OWNER, title: 'Price drop: Test', body: 'Now $950 per person (was $1000).', url: `/#/search/${id}` },
    ]);
    expect((await getSearch(env.DB, id))!.alerted_per_person).toBe(950);
  });

  it('stays quiet on a smaller drop or a rise', async () => {
    const id = await watched();
    expect((await scrape(later, priced(951))).notices).toEqual([]);
    expect((await scrape(later + WATCH_INTERVAL_MS + 1, priced(1300))).notices).toEqual([]);
    expect((await getSearch(env.DB, id))!.alerted_per_person).toBe(1000);
  });

  it('alerts the first time the price reaches the target, even on a small drop', async () => {
    await watched(990);
    const { notices } = await scrape(later, priced(990));
    expect(notices.map((n) => n.title)).toEqual(['Price drop: Test']);
  });

  it('finds trips with standby first, last, in the middle and the whole way, and fetches the flights home for every ticket', async () => {
    // Tickets from home land at 8:00, tickets from a hub leave at 14:00, and Southwest flies 10:00 to 11:00 everywhere.
    const georgia = (l: Lookup): FareOption[] => {
      if (l.airline === 'WN') return [southwest(l.from, l.to, `${l.date}T10:00`, `${l.date}T11:00`)];
      if (l.from === 'SLC') return [nonstop(l.to === 'SAV' ? 800 : 100, l.from, l.to, `${l.date}T06:00`, 120)];
      return [nonstop(300, l.from, l.to, `${l.date}T14:00`, 120)];
    };
    const { id } = await createSearch(env.DB, OWNER, params({ destinations: ['SAV'], hubs: ['ATL', 'DEN'], standby: undefined }), T0);
    while ((await getSearch(env.DB, id))!.status === 'running') await scrape(T0, georgia);

    const trips = await results(id);
    const kinds = trips.map((t) => `${t.placement ?? 'cash'} ${t.perPerson}`);
    expect(kinds.slice(0, 2)).toEqual(['whole 0', 'last 100']);
    expect(kinds).toEqual(expect.arrayContaining(['first 300', 'cash 800']));
    expect(trips[0]).toMatchObject({ total: 0, savings: 1600 });
    expect(trips.every((t) => t.returnSegments !== null)).toBe(true);

    // A standby in the middle needs its two tickets' flights home to meet the same day; here they can't, but both were asked for.
    const homes = await env.DB.prepare("SELECT params FROM lookups WHERE json_extract(params, '$.kind') = 'back'").all<{ params: string }>();
    const asked = homes.results.map((r) => JSON.parse(r.params) as Lookup).map((l) => `${l.from}>${l.to}`);
    expect(asked).toEqual(expect.arrayContaining(['SLC>DEN', 'DEN>SAV', 'SLC>ATL', 'ATL>SAV']));
    expect(trips.some((t) => t.placement === 'middle')).toBe(false);
  });

  it('alerts on the cheapest trip with a ticket, since standby the whole way is always free', async () => {
    const fares = (cut: number) => (l: Lookup): FareOption[] =>
      l.airline === 'WN'
        ? [southwest(l.from, l.to, `${l.date}T10:00`, `${l.date}T11:00`)]
        : [nonstop(l.from === 'SLC' ? 1000 - cut : 300, l.from, l.to, `${l.date}T${l.from === 'SLC' ? '06' : '14'}:00`, 120)];
    const { id } = await createSearch(env.DB, OWNER, params({ watch: true, destinations: ['SAV'], hubs: ['DEN'], standby: ['whole'] }), T0);
    const run = async (at: number, cut: number) => {
      const notices = [];
      do notices.push(...(await scrape(at, fares(cut))).notices);
      while ((await getSearch(env.DB, id))!.status === 'running');
      return notices;
    };

    expect((await run(T0, 0)).map((n) => n.body)).toEqual(['Cheapest is $1000 per person. Standby the whole way is free.']);
    expect(await getSearch(env.DB, id)).toMatchObject({ best_per_person: 0, alerted_per_person: 1000 });
    expect(await run(later, 0)).toEqual([]);
    expect((await run(later + WATCH_INTERVAL_MS + 1, 100)).map((n) => n.body)).toEqual(['Now $900 per person (was $1000).']);
  });

  it('does not re-run a search that is not a watch', async () => {
    await createSearch(env.DB, OWNER, params({ buddyPass: false }), T0);
    await scrape(T0, priced(1000));
    expect((await claimWork(env.DB, 500, later)).lookups).toEqual([]);
  });
});

describe('SerpApi budget', () => {
  it('counts backup calls against this month only', async () => {
    await createSearch(env.DB, OWNER, params({ buddyPass: false }), T0);
    await scrape(T0, () => [], 3);
    expect((await claimWork(env.DB, 1, T0)).serpapiRemaining).toBe(SERPAPI_MONTHLY_CAP - 3);
    expect((await claimWork(env.DB, 1, Date.parse('2027-02-01T00:00:00Z'))).serpapiRemaining).toBe(SERPAPI_MONTHLY_CAP);
  });
});

describe('rechecking when a search is opened', () => {
  const STALE = T0 + FRESH_MS + 1;

  /** The Manchester search, run to the end at T0. */
  async function finished(over = {}) {
    const { id } = await createSearch(env.DB, OWNER, params(over), T0);
    while ((await getSearch(env.DB, id))!.status === 'running') await scrape(T0, manchester());
    return id;
  }

  it("re-queues the best trips' fares and the Southwest schedules they rest on, then rebuilds the results", async () => {
    const id = await finished();
    const before = await results(id);
    const { queued } = await recheck(env.DB, id, STALE);
    expect((await getSearch(env.DB, id))).toMatchObject({ status: 'running', phase: 2, last_recheck_at: STALE });

    const work = await claimWork(env.DB, 500, STALE);
    expect(work.lookups).toHaveLength(queued);
    const buddy = before.find((t) => t.kind === 'buddy')!;
    const sb = buddy.parts.find((x) => x.kind === 'standby')!;
    const asked = work.lookups.map((l) => `${l.kind === 'back' ? 'home' : (l.airline ?? 'cash')} ${l.from}>${l.to}@${l.date}`);
    expect(asked).toContain(`cash DEN>MAN@${buddy.depart}`);
    expect(asked).toContain(`WN SLC>DEN@${sb.out.date}`);
    expect(asked).toContain(`WN DEN>SLC@${sb.back!.date}`);
    expect(asked).toContain(`home DEN>MAN@${buddy.depart}`);
    // Only what the shown trips rest on: nothing like a whole new run.
    expect(queued).toBeLessThanOrEqual(RECHECK_TOP * 4);

    const cheaper = (l: Lookup) => (l.kind === 'back' ? homeward(l) : manchester(500)(l));
    await ingest(env.DB, work.lookups.map((l) => ({ key: l.key, ok: true, source: 'scraper', options: cheaper(l) })), 0, STALE);
    const s = await getSearch(env.DB, id);
    expect(s).toMatchObject({ status: 'done', last_run_at: STALE });
    expect((await results(id))[0]).toMatchObject({ kind: 'buddy', perPerson: 500, fetchedAt: STALE });
  });

  it('rechecks only the top few trips', async () => {
    const id = await finished({ buddyPass: false, destinations: ['MAN', 'LHR', 'DUB', 'CDG', 'AMS', 'FRA', 'MAD'] });
    expect((await results(id)).length).toBeGreaterThan(RECHECK_TOP);
    expect((await recheck(env.DB, id, STALE)).queued).toBe(RECHECK_TOP * 2); // each fare and its flights home
  });

  it('leaves fares fetched recently alone, and says so without starting anything', async () => {
    const id = await finished();
    expect(await recheck(env.DB, id, T0 + FRESH_MS - 1)).toEqual({ queued: 0, notices: [] });
    expect(await getSearch(env.DB, id)).toMatchObject({ status: 'done', last_recheck_at: T0 + FRESH_MS - 1 });
  });

  it('happens at most once an hour', async () => {
    const id = await finished();
    const first = STALE - 1000;
    await recheck(env.DB, id, first); // still fresh, so nothing queued, but it counts
    expect((await recheck(env.DB, id, STALE + 1000)).queued).toBe(0); // old now, but within the hour
    expect((await recheck(env.DB, id, first + RECHECK_COOLDOWN_MS)).queued).toBeGreaterThan(0);
  });

  it('does nothing to a search that is running again', async () => {
    const id = await finished({ watch: true });
    await claimWork(env.DB, 500, T0 + WATCH_INTERVAL_MS + 1); // the watch re-runs, keeping its old results meanwhile
    const s = await getSearch(env.DB, id);
    expect(s).toMatchObject({ status: 'running' });
    expect(s!.results).not.toBeNull();
    expect((await recheck(env.DB, id, STALE)).queued).toBe(0);
  });

  it('waits while the scraper is already busy', async () => {
    const id = await finished();
    const filler = Array.from({ length: RECHECK_BUSY_LIMIT + 1 }, (_, i) =>
      env.DB.prepare("INSERT INTO lookups (key, params, status, queued_at, attempts) VALUES (?, '{}', 'queued', ?, 0)").bind(`busy${i}`, T0),
    );
    await env.DB.batch(filler);
    expect((await recheck(env.DB, id, STALE)).queued).toBe(0);
    expect((await getSearch(env.DB, id))!.last_recheck_at).toBeNull();
  });
});

describe('several scrapers at once', () => {
  it('let a backup scraper take only work that has waited, leaving fresh work to the main one', async () => {
    await createSearch(env.DB, OWNER, params({ buddyPass: false }), T0);
    const wait = 15 * 60_000;
    expect((await claimWork(env.DB, 500, T0 + wait - 1, wait)).lookups).toEqual([]);
    expect((await claimWork(env.DB, 500, T0 + wait, wait)).lookups).toHaveLength(1);
  });

  it('never hand the same lookup to two of them', async () => {
    await createSearch(env.DB, OWNER, params({ leave: exact('2027-04-10', 3) }), T0);
    const claims = await Promise.all([1, 2, 3].map(() => claimWork(env.DB, 4, T0)));
    const keys = claims.flatMap((c) => c.lookups.map((l) => l.key));
    expect(keys.length).toBeGreaterThan(4);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('hand each claim the oldest lookups first', async () => {
    await createSearch(env.DB, OWNER, params({ buddyPass: false, leave: exact('2027-04-10') }), T0);
    await createSearch(env.DB, OWNER, params({ buddyPass: false, leave: exact('2027-06-10'), ret: exact('2027-06-20') }), T0 + 1000);
    expect((await claimWork(env.DB, 1, T0 + 2000)).lookups.map((l) => l.date)).toEqual(['2027-04-10']);
    expect((await claimWork(env.DB, 1, T0 + 2000)).lookups.map((l) => l.date)).toEqual(['2027-06-10']);
    expect((await claimWork(env.DB, 1, T0 + 2000)).lookups).toEqual([]);
  });

  it('start a watch that is due only once, so a price drop is told once', async () => {
    await createSearch(env.DB, OWNER, params({ watch: true, buddyPass: false }), T0);
    await scrape(T0, () => [nonstop(1000, 'SLC', 'MAN', '2027-04-10T09:00')]);
    const later = T0 + WATCH_INTERVAL_MS + 1;
    // Someone else's search has just fetched the same fares, cheaper, so the watch's re-run finishes at once.
    await env.DB.prepare('UPDATE lookups SET fetched_at = ?').bind(T0 - FRESH_MS).run();
    await createSearch(env.DB, 'mom@example.com', params({ buddyPass: false, name: 'Mom' }), later - 10);
    await scrape(later - 10, () => [nonstop(900, 'SLC', 'MAN', '2027-04-10T09:00')]);

    const claims = await Promise.all([1, 2, 3].map(() => claimWork(env.DB, 500, later)));
    expect(claims.flatMap((c) => c.notices).map((n) => n.title)).toEqual(['Price drop: Test']);
  });
});
