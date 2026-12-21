import { OAuthProvider } from '@cloudflare/workers-oauth-provider';
import { body, err, familyApi, json } from './api';
import { familyMember, isScraper } from './auth';
import { authorize } from './authorize';
import { SITE } from './config';
import type { Env } from './env';
import { tick } from './github';
import { mcp } from './mcp';
import { sendNotices } from './push';
import { claimWork, ingest, type LookupResult } from './store';

/** The site, its API and the scraper's endpoints: everything but the AI connector itself. */
const site = {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    const now = Date.now();
    if (path === '/authorize') return authorize(req, env);
    if (!path.startsWith('/api/')) return env.ASSETS.fetch(req);

    if (path.startsWith('/api/scraper/')) {
      if (!isScraper(req, env)) return err(401, 'Bad scraper token');
      if (path === '/api/scraper/work' && req.method === 'GET') {
        const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') ?? 100) || 100));
        const waitedMin = Math.max(0, Number(url.searchParams.get('waited') ?? 0) || 0);
        const work = await claimWork(env.DB, limit, now, waitedMin * 60_000);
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
    return familyApi(req, env, ctx, me);
  },
} satisfies ExportedHandler<Env>;

const provider = new OAuthProvider<Env>({
  apiRoute: '/mcp',
  apiHandler: mcp,
  defaultHandler: site,
  authorizeEndpoint: '/authorize',
  tokenEndpoint: '/oauth/token',
  clientRegistrationEndpoint: '/oauth/register',
  clientIdMetadataDocumentEnabled: true,
  scopesSupported: ['flights', 'offline_access'],
  requiredScopes: ['flights'],
  resourceMetadata: { resource: `${SITE}/mcp`, authorization_servers: [SITE] },
});

export default {
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(tick(env, Date.now()));
  },
  fetch: (req: Request, env: Env, ctx: ExecutionContext) => provider.fetch(req, env, ctx),
} satisfies ExportedHandler<Env>;
