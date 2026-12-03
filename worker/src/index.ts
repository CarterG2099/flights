import { familyMember, isScraper } from './auth';
import { DEFAULT_HUBS } from './config';
import type { Env } from './env';
import { startScraper, tick } from './github';
import { parseSubscription, removeSubscription, saveSubscription, sendNotices } from './push';
import {
  claimWork,
  createSearch,
  deleteSearch,
  getSearch,
  ingest,
  isoDay,
  listSearches,
  progress,
  startRun,
  type LookupResult,
} from './store';
import type { SearchParams } from './types';
import { estimate, parseSearch } from './validate';

const json = (data: unknown, status = 200) => Response.json(data, { status });
const err = (status: number, error: string) => json({ error }, status);

async function body(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

export default {
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(tick(env, Date.now()));
  },

  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const now = Date.now();
    if (!path.startsWith('/api/')) return env.ASSETS.fetch(req);

    if (path.startsWith('/api/scraper/')) {
      if (!isScraper(req, env)) return err(401, 'Bad scraper token');
      if (path === '/api/scraper/work' && req.method === 'GET') {
        const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') ?? 100) || 100));
        const work = await claimWork(env.DB, limit, now);
        ctx.waitUntil(sendNotices(env, work.notices));
        return json({ lookups: work.lookups, serpapiRemaining: work.serpapiRemaining });
      }
      if (path === '/api/scraper/results' && req.method === 'POST') {
        const b = (await body(req)) as { results?: LookupResult[]; serpapiCalls?: number } | null;
        if (!b || !Array.isArray(b.results)) return err(400, 'Expected { results: [...] }');
        const notices = await ingest(env.DB, b.results, Number(b.serpapiCalls) || 0, now);
        ctx.waitUntil(sendNotices(env, notices));
        return json({ saved: b.results.length });
      }
      return err(404, 'Not found');
    }

    const me = await familyMember(req, env);
    if (!me) return err(403, 'Not signed in as a family member');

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

    const m = path.match(/^\/api\/searches\/([0-9a-f-]{36})(\/rerun)?$/);
    if (m) {
      const s = await getSearch(env.DB, m[1]!);
      if (!s) return err(404, 'No such search');
      if (m[2] && req.method === 'POST') {
        if (s.status === 'running') return err(409, 'Already running');
        ctx.waitUntil(sendNotices(env, await startRun(env.DB, s.id, JSON.parse(s.params) as SearchParams, now)));
        ctx.waitUntil(startScraper(env));
        return json({ id: s.id });
      }
      if (!m[2] && req.method === 'GET') {
        return json({
          id: s.id,
          owner: s.owner,
          params: JSON.parse(s.params) as SearchParams,
          status: s.status,
          phase: s.phase,
          progress: await progress(env.DB, s.id),
          results: s.results ? JSON.parse(s.results) : [],
          bestPerPerson: s.best_per_person,
          lastRunAt: s.last_run_at,
        });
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
  },
} satisfies ExportedHandler<Env>;
