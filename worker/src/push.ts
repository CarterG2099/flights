import { buildPushPayload } from '@block65/webcrypto-web-push';
import type { Env } from './env';
import type { Notice } from './store';

export interface Subscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export function parseSubscription(body: unknown): Subscription | null {
  const b = body as Partial<Subscription> | null;
  if (!b || typeof b.endpoint !== 'string' || !b.endpoint.startsWith('https://')) return null;
  if (typeof b.keys?.p256dh !== 'string' || typeof b.keys?.auth !== 'string') return null;
  return { endpoint: b.endpoint, keys: { p256dh: b.keys.p256dh, auth: b.keys.auth } };
}

export async function saveSubscription(db: D1Database, owner: string, s: Subscription, now: number): Promise<void> {
  await db
    .prepare(
      `INSERT INTO push_subscriptions (endpoint, owner, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (endpoint) DO UPDATE SET owner = excluded.owner, p256dh = excluded.p256dh, auth = excluded.auth`,
    )
    .bind(s.endpoint, owner, s.keys.p256dh, s.keys.auth, now)
    .run();
}

export async function removeSubscription(db: D1Database, owner: string, endpoint: string): Promise<void> {
  await db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND owner = ?').bind(endpoint, owner).run();
}

/**
 * Sends each notice to every phone its owner has subscribed. A subscription
 * the push service says is gone (404/410) is deleted; anything else is left
 * for the next notice.
 */
export async function sendNotices(env: Env, notices: Notice[], send: typeof fetch = fetch): Promise<number> {
  let sent = 0;
  for (const n of notices) {
    const subs = await env.DB.prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE owner = ?')
      .bind(n.owner)
      .all<{ endpoint: string; p256dh: string; auth: string }>();
    for (const s of subs.results) {
      // RFC 8291 (aes128gcm) encryption; iPhones and Android both accept it.
      const payload = await buildPushPayload(
        { data: { title: n.title, body: n.body, url: n.url }, options: { ttl: 24 * 60 * 60, urgency: 'normal' } },
        { endpoint: s.endpoint, expirationTime: null, keys: { p256dh: s.p256dh, auth: s.auth } },
        { subject: env.VAPID_CONTACT, publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY },
      );
      const res = await send(s.endpoint, payload);
      if (res.status === 404 || res.status === 410) {
        await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(s.endpoint).run();
      } else if (res.ok) {
        sent++;
      } else {
        console.error(`push to ${new URL(s.endpoint).host} failed: ${res.status} ${await res.text()}`);
      }
    }
  }
  return sent;
}
