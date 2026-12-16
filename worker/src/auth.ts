import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { Env } from './env';

let keys: JWTVerifyGetKey | null = null;

/** Tests sign their own tokens and swap in the matching keys. */
export function useAccessKeys(k: JWTVerifyGetKey | null): void {
  keys = k;
}

/**
 * The signed-in family member, from the token Cloudflare Access adds to every
 * request it lets through. Checked here as well as at Access, so a
 * misconfigured Access app fails closed instead of open.
 */
export async function familyMember(req: Request, env: Env): Promise<string | null> {
  // `wrangler dev` has no Access in front of it. Set only in .dev.vars, and
  // honoured only on localhost, which a deployed Worker's URL never is.
  const host = new URL(req.url).hostname;
  if (env.DEV_USER_EMAIL && (host === 'localhost' || host === '127.0.0.1')) return env.DEV_USER_EMAIL;

  const token = req.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) return null;
  keys ??= createRemoteJWKSet(new URL(`https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`));
  try {
    const { payload } = await jwtVerify(token, keys, {
      issuer: `https://${env.ACCESS_TEAM_DOMAIN}`,
      audience: env.ACCESS_AUD,
    });
    const email = typeof payload.email === 'string' ? payload.email.toLowerCase() : null;
    return email && onFamilyList(env, email) ? email : null;
  } catch {
    return null;
  }
}

/** Checked on every request, so taking someone off the list also cuts off their AI connectors. */
export function onFamilyList(env: Env, email: string): boolean {
  return env.ALLOWED_EMAILS.split(',').map((e) => e.trim().toLowerCase()).includes(email.toLowerCase());
}

export function isScraper(req: Request, env: Env): boolean {
  const header = req.headers.get('Authorization') ?? '';
  const expected = `Bearer ${env.SCRAPER_TOKEN}`;
  if (!env.SCRAPER_TOKEN || header.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < header.length; i++) diff |= header.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
