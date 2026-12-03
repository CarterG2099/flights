import { SCRAPER_REPO, SCRAPER_WORKFLOW } from './config';
import type { Env } from './env';
import { hasWork } from './store';

/**
 * Asks GitHub to run the scraper now. GitHub's own schedule is best effort and
 * can skip runs for hours on a quiet repo, so the Worker starts it instead. If
 * a run is already going, GitHub queues this one behind it.
 */
export async function startScraper(env: Env, send: typeof fetch = fetch): Promise<boolean> {
  if (!env.GITHUB_TOKEN) return false;
  const res = await send(`https://api.github.com/repos/${SCRAPER_REPO}/actions/workflows/${SCRAPER_WORKFLOW}/dispatches`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'flights-worker',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: JSON.stringify({ ref: 'main' }),
  });
  if (res.status === 204) return true;
  console.error(`GitHub would not start the scraper: ${res.status} ${await res.text()}`);
  return false;
}

/** The cron: start the scraper when lookups are waiting or a watched search is due. */
export async function tick(env: Env, now: number, send: typeof fetch = fetch): Promise<void> {
  if (await hasWork(env.DB, now)) await startScraper(env, send);
}
