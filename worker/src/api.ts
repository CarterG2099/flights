import { DEFAULT_HUBS } from './config';
import type { Env } from './env';
import { startScraper } from './github';
import { parseSubscription, removeSubscription, saveSubscription, sendNotices } from './push';
import { createSearch, deleteSearch, editSearch, getSearch, isoDay, listSearches, progress, recheck, startRun } from './store';
import { upgradeTrip } from './itinerary';
import type { Itinerary, SearchParams } from './types';
import { estimate, parseSearch } from './validate';

export const json = (data: unknown, status = 200) => Response.json(data, { status });
export const err = (status: number, error: string) => json({ error }, status);

export async function body(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

/**
 * The family's API, for someone already known to be on the family list: the
 * site after Access, or the AI connector after its token.
 */
export async function familyApi(req: Request, env: Env, ctx: ExecutionContext, me: string): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  const now = Date.now();

  if (path === '/api/me' && req.method === 'GET') {
    return json({ email: me, vapidPublicKey: env.VAPID_PUBLIC_KEY, defaultHubs: DEFAULT_HUBS });
  }

  if (path === '/api/estimate' && req.method === 'POST') {
    const parsed = parseSearch(await body(req), isoDay(now));
    if (!parsed.ok) return err(400, parsed.error);
    return json(estimate(parsed.params, isoDay(now)));
  }

  if (path === '/api/searches' && req.method === 'GET') {
    const rows = await listSearches(env.DB);
    return json(
      rows.map((r) => ({
        id: r.id,
        owner: r.owner,
        params: JSON.parse(r.params) as SearchParams,
        status: r.status,
        bestPerPerson: r.best_per_person,
        createdAt: r.created_at,
        lastRunAt: r.last_run_at,
      })),
    );
  }

  if (path === '/api/searches' && req.method === 'POST') {
    const parsed = parseSearch(await body(req), isoDay(now));
    if (!parsed.ok) return err(400, parsed.error);
    const { id, notices } = await createSearch(env.DB, me, parsed.params, now);
    ctx.waitUntil(sendNotices(env, notices));
    ctx.waitUntil(startScraper(env));
    return json({ id }, 201);
  }

  const m = path.match(/^\/api\/searches\/([0-9a-f-]{36})(\/rerun|\/recheck)?$/);
  if (m) {
    const s = await getSearch(env.DB, m[1]!);
    if (!s) return err(404, 'No such search');
    if (m[2] === '/recheck' && req.method === 'POST') {
      const { queued, notices } = await recheck(env.DB, s.id, now);
      ctx.waitUntil(sendNotices(env, notices));
      if (queued) ctx.waitUntil(startScraper(env));
      return json({ queued });
    }
    if (m[2] === '/rerun' && req.method === 'POST') {
      if (s.status === 'running') return err(409, 'Already running');
      ctx.waitUntil(sendNotices(env, await startRun(env.DB, s.id, JSON.parse(s.params) as SearchParams, now)));
      ctx.waitUntil(startScraper(env));
      return json({ id: s.id });
    }
    if (!m[2] && req.method === 'GET') {
      const params = JSON.parse(s.params) as SearchParams;
      return json({
        id: s.id,
        owner: s.owner,
        params,
        status: s.status,
        phase: s.phase,
        // Running again only because someone opened it, not a whole new run.
        rechecking: s.status === 'running' && s.last_recheck_at !== null && s.last_recheck_at >= (s.last_run_at ?? 0),
        progress: await progress(env.DB, s.id),
        results: s.results ? (JSON.parse(s.results) as Itinerary[]).map((t) => upgradeTrip(params, t)) : [],
        bestPerPerson: s.best_per_person,
        lastRunAt: s.last_run_at,
      });
    }
    if (!m[2] && req.method === 'PUT') {
      if (s.owner !== me) return err(403, 'Only the person who made a search can edit it');
      const parsed = parseSearch(await body(req), isoDay(now));
      if (!parsed.ok) return err(400, parsed.error);
      ctx.waitUntil(sendNotices(env, await editSearch(env.DB, s.id, parsed.params, now)));
      ctx.waitUntil(startScraper(env));
      return json({ id: s.id });
    }
    if (!m[2] && req.method === 'DELETE') {
      if (s.owner !== me) return err(403, 'Only the person who made a search can delete it');
      await deleteSearch(env.DB, s.id);
      return new Response(null, { status: 204 });
    }
  }

  if (path === '/api/push' && req.method === 'POST') {
    const sub = parseSubscription(await body(req));
    if (!sub) return err(400, 'Not a push subscription');
    await saveSubscription(env.DB, me, sub, now);
    return json({ ok: true });
  }
  if (path === '/api/push' && req.method === 'DELETE') {
    const b = (await body(req)) as { endpoint?: string } | null;
    if (!b?.endpoint) return err(400, 'Expected { endpoint }');
    await removeSubscription(env.DB, me, b.endpoint);
    return new Response(null, { status: 204 });
  }
  if (path === '/api/push/test' && req.method === 'POST') {
    const sent = await sendNotices(env, [{ owner: me, title: 'Flights', body: 'Notifications are working.', url: '/' }]);
    return json({ sent });
  }

  return err(404, 'Not found');
}
