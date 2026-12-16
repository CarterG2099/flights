import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLAIM_TIMEOUT_MS, WATCH_INTERVAL_MS } from '../src/config';
import type { Env } from '../src/env';
import { startScraper, tick } from '../src/github';
import worker from '../src/index';
import { claimWork, createSearch, hasWork, ingest } from '../src/store';
import { nonstop, params } from './fixtures';

const T0 = Date.parse('2027-01-01T12:00:00Z');
const withToken = { ...(env as unknown as Env), GITHUB_TOKEN: 'test-github-token' };

beforeEach(async () => {
  await env.DB.batch(
    ['searches', 'search_lookups', 'lookups', 'push_subscriptions', 'serpapi_usage'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
});

afterEach(() => vi.restoreAllMocks());

/** A stand-in for fetch that records each request and answers like GitHub does. */
function github(status = 204) {
  const calls: Request[] = [];
  const send = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(new Request(input, init));
    return new Response(status === 204 ? null : 'Bad credentials', { status });
  }) as typeof fetch;
  return { calls, send };
}

describe('startScraper', () => {
  it("asks GitHub to run the scraper workflow on main, with the Worker's token", async () => {
    const gh = github();
    expect(await startScraper(withToken, gh.send)).toBe(true);
    expect(gh.calls).toHaveLength(1);
    const req = gh.calls[0]!;
    expect(req.method).toBe('POST');
    expect(req.url).toBe('https://api.github.com/repos/CarterG2099/flights/actions/workflows/scrape.yml/dispatches');
    expect(req.headers.get('Authorization')).toBe('Bearer test-github-token');
    expect(req.headers.get('User-Agent')).toBeTruthy();
    expect(await req.json()).toEqual({ ref: 'main' });
  });

  it('says so when GitHub refuses', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await startScraper(withToken, github(401).send)).toBe(false);
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('401'));
  });

  it('does nothing without a token, as in local development', async () => {
    const gh = github();
    expect(await startScraper(env as unknown as Env, gh.send)).toBe(false);
    expect(gh.calls).toHaveLength(0);
  });
});

describe('hasWork', () => {
  it('is true while lookups wait, false while a run holds them, and true again if that run died', async () => {
    expect(await hasWork(env.DB, T0)).toBe(false);
    await createSearch(env.DB, 'carter@example.com', params({ buddyPass: false }), T0);
    expect(await hasWork(env.DB, T0)).toBe(true);
    await claimWork(env.DB, 500, T0);
    expect(await hasWork(env.DB, T0 + 60_000)).toBe(false);
    expect(await hasWork(env.DB, T0 + CLAIM_TIMEOUT_MS + 1)).toBe(true);
  });

  it('is true when a watched search is due to run again', async () => {
    await createSearch(env.DB, 'carter@example.com', params({ buddyPass: false, watch: true }), T0);
    for (let step = 0; step < 2; step++) {
      const work = await claimWork(env.DB, 500, T0); // the fare, then the flights home
      await ingest(env.DB, work.lookups.map((l) => ({ key: l.key, ok: true, source: 'scraper', options: [nonstop(900, l.from, l.to, `${l.date}T12:00`)] })), 0, T0);
    }
    expect(await hasWork(env.DB, T0 + 60_000)).toBe(false);
    expect(await hasWork(env.DB, T0 + WATCH_INTERVAL_MS + 1)).toBe(true);
  });
});

describe('tick (the every-10-minutes cron)', () => {
  it('starts the scraper only when there is work', async () => {
    const gh = github();
    await tick(withToken, T0, gh.send);
    expect(gh.calls).toHaveLength(0);
    await createSearch(env.DB, 'carter@example.com', params({ buddyPass: false }), T0);
    await tick(withToken, T0, gh.send);
    expect(gh.calls).toHaveLength(1);
  });
});

describe('the site', () => {
  async function post(path: string, body?: unknown) {
    const ctx = createExecutionContext();
    const headers = new Headers({ 'Content-Type': 'application/json' });
    const devEnv = { ...withToken, DEV_USER_EMAIL: 'carter@example.com' };
    const res = await worker.fetch(new Request(`http://localhost${path}`, { method: 'POST', headers, body: JSON.stringify(body ?? {}) }), devEnv, ctx);
    await waitOnExecutionContext(ctx);
    return res;
  }

  it('starts the scraper as soon as a search is made or re-run, without waiting for the cron', async () => {
    const calls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      calls.push(new Request(input).url);
      return new Response(null, { status: 204 });
    });
    const search = { origins: ['SLC'], destinations: ['MAN'], leave: { mode: 'exact', date: '2099-04-10' }, ret: { mode: 'exact', date: '2099-04-20' } };
    const res = await post('/api/searches', search);
    expect(res.status).toBe(201);
    expect(calls.filter((u) => u.includes('/actions/workflows/scrape.yml/dispatches'))).toHaveLength(1);

    await env.DB.prepare("UPDATE searches SET status = 'done'").run();
    const { id } = (await res.json()) as { id: string };
    expect((await post(`/api/searches/${id}/rerun`)).status).toBe(200);
    expect(calls.filter((u) => u.includes('/actions/workflows/scrape.yml/dispatches'))).toHaveLength(2);
  });
});
