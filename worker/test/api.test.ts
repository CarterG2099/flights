import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { useAccessKeys } from '../src/auth';
import type { Env } from '../src/env';
import worker from '../src/index';
import { FRESH_MS } from '../src/config';
import { sendNotices } from '../src/push';
import { claimWork, createSearch, ingest } from '../src/store';
import type { Itinerary } from '../src/types';
import { nonstop, params } from './fixtures';

let sign: (email: string, aud?: string) => Promise<string>;

beforeAll(async () => {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' };
  useAccessKeys(createLocalJWKSet({ keys: [jwk] }));
  sign = (email, aud = 'test-aud') =>
    new SignJWT({ email })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer('https://family.cloudflareaccess.com')
      .setAudience(aud)
      .setExpirationTime('1h')
      .sign(privateKey);
});

afterAll(() => useAccessKeys(null));

beforeEach(async () => {
  await env.DB.batch(
    ['searches', 'search_lookups', 'lookups', 'push_subscriptions', 'serpapi_usage'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
});

async function call(path: string, init: RequestInit & { as?: string; token?: string } = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.as) headers.set('Cf-Access-Jwt-Assertion', await sign(init.as));
  if (init.token) headers.set('Authorization', `Bearer ${init.token}`);
  if (init.body) headers.set('Content-Type', 'application/json');
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`https://flights.test${path}`, { ...init, headers }), env as unknown as Env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

const CARTER = 'carter@example.com';
const MOM = 'mom@example.com';
const search = { origins: ['SLC'], destinations: ['MAN'], leave: { mode: 'exact', date: '2099-04-10' }, ret: { mode: 'exact', date: '2099-04-20' } };

describe('family login', () => {
  it('refuses requests without an Access token', async () => {
    expect((await call('/api/me')).status).toBe(403);
  });

  it('refuses a valid token for someone not on the family list', async () => {
    expect((await call('/api/me', { as: 'stranger@example.com' })).status).toBe(403);
  });

  it('refuses a token minted for a different Access app', async () => {
    const headers = { 'Cf-Access-Jwt-Assertion': await sign(CARTER, 'other-app') };
    expect((await call('/api/me', { headers })).status).toBe(403);
  });

  it('honours the local-development login only on localhost', async () => {
    const devEnv = { ...(env as unknown as Env), DEV_USER_EMAIL: CARTER };
    const ask = async (host: string) => {
      const ctx = createExecutionContext();
      const res = await worker.fetch(new Request(`http://${host}/api/me`), devEnv, ctx);
      await waitOnExecutionContext(ctx);
      return res.status;
    };
    expect(await ask('localhost:8787')).toBe(200);
    expect(await ask('flights.cgividen20.workers.dev')).toBe(403);
  });

  it('lets a family member in, case-insensitively', async () => {
    const res = await call('/api/me', { as: 'Carter@Example.com' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ email: CARTER, vapidPublicKey: 'test-public-key' });
  });
});

describe('searches', () => {
  it('explains what is wrong with a bad search', async () => {
    const res = await call('/api/searches', { method: 'POST', as: CARTER, body: JSON.stringify({ ...search, origins: ['SALT'] }) });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "SALT isn't an airport code or a place we know" });
  });

  it('estimates how many lookups a search needs', async () => {
    const res = await call('/api/estimate', { method: 'POST', as: CARTER, body: JSON.stringify({ ...search, destinations: ['anywhere'] }) });
    expect(await res.json()).toEqual({ lookups: 73, pairs: 1, samples: 1, refine: 1, later: 0 });
  });

  it('creates, lists, shows, and lets only the owner delete', async () => {
    const created = await call('/api/searches', { method: 'POST', as: CARTER, body: JSON.stringify(search) });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };

    const list = (await (await call('/api/searches', { as: MOM })).json()) as { id: string; owner: string }[];
    expect(list).toEqual([expect.objectContaining({ id, owner: CARTER, status: 'running' })]);

    const detail = await (await call(`/api/searches/${id}`, { as: MOM })).json();
    expect(detail).toMatchObject({ id, status: 'running', progress: { done: 0, total: 1 }, results: [] });

    expect((await call(`/api/searches/${id}`, { method: 'DELETE', as: MOM })).status).toBe(403);
    expect((await call(`/api/searches/${id}`, { method: 'DELETE', as: CARTER })).status).toBe(204);
    expect((await call(`/api/searches/${id}`, { as: CARTER })).status).toBe(404);
  });

  it('serves a buddy-pass trip saved before trips had parts as a standby first', async () => {
    const { id } = await createSearch(env.DB, CARTER, params(), Date.now());
    const wn = { from: 'SLC', to: 'DEN', dep: '2027-04-10T07:00', arr: '2027-04-10T08:30', durationMin: 90, airline: 'WN', flightNo: '1' };
    const leg = { date: '2027-04-10', flights: 1, offDay: false, suggested: wn, backups: 0, risk: 'risky', backupPrice: null };
    const old = {
      kind: 'buddy', from: 'DEN', to: 'MAN', depart: '2027-04-10', ret: '2027-04-20', perPerson: 600, total: 1200, airlines: ['Delta'], stops: 0, durationMin: 540,
      segments: [], returnSegments: null, buddy: { hub: 'DEN', out: leg, back: null }, savings: null, hiddenCheaper: null, fetchedAt: null, googleUrl: 'https://g/x',
    };
    await env.DB.prepare("UPDATE searches SET status = 'done', results = ? WHERE id = ?").bind(JSON.stringify([old]), id).run();
    const { results } = (await (await call(`/api/searches/${id}`, { as: MOM })).json()) as { results: Itinerary[] };
    expect(results[0]).toMatchObject({ placement: 'first', from: 'SLC', to: 'MAN' });
    expect(results[0]!.parts).toMatchObject([{ kind: 'standby', from: 'SLC', to: 'DEN', out: { suggested: [wn] } }, { kind: 'paid', from: 'DEN' }]);
  });

  it('lets only the owner edit a search, which clears its results and searches again with the new settings', async () => {
    const { id } = (await (await call('/api/searches', { method: 'POST', as: CARTER, body: JSON.stringify({ ...search, buddyPass: false }) })).json()) as { id: string };
    for (let step = 0; step < 2; step++) {
      const work = await claimWork(env.DB, 500, Date.now()); // the fare, then the flights home
      await ingest(env.DB, work.lookups.map((l) => ({ key: l.key, ok: true, source: 'scraper', options: [nonstop(900, l.from, l.to, `${l.date}T12:00`)] })), 0, Date.now());
    }
    expect(await (await call(`/api/searches/${id}`, { as: CARTER })).json()).toMatchObject({ status: 'done', bestPerPerson: 900 });

    const changed = { ...search, buddyPass: false, destinations: ['CDG'], name: 'Paris' };
    expect((await call(`/api/searches/${id}`, { method: 'PUT', as: MOM, body: JSON.stringify(changed) })).status).toBe(403);
    expect((await call(`/api/searches/${id}`, { method: 'PUT', as: CARTER, body: JSON.stringify({ ...changed, origins: ['SALT'] }) })).status).toBe(400);
    expect(await (await call(`/api/searches/${id}`, { as: CARTER })).json()).toMatchObject({ status: 'done', params: { destinations: ['MAN'] } }); // refused edits change nothing

    const saved = await call(`/api/searches/${id}`, { method: 'PUT', as: CARTER, body: JSON.stringify(changed) });
    expect(await saved.json()).toEqual({ id });
    expect(await (await call(`/api/searches/${id}`, { as: CARTER })).json()).toMatchObject({
      status: 'running',
      results: [],
      bestPerPerson: null,
      params: { name: 'Paris', destinations: ['CDG'] },
      progress: { done: 0, total: 1 },
    });
    const work = await claimWork(env.DB, 500, Date.now());
    expect(work.lookups.map((l) => l.to)).toEqual(['CDG']);
    const notices = await ingest(env.DB, work.lookups.map((l) => ({ key: l.key, ok: true, source: 'scraper', options: [nonstop(700, l.from, l.to, `${l.date}T12:00`)] })), 0, Date.now());
    const home = await claimWork(env.DB, 500, Date.now());
    notices.push(...(await ingest(env.DB, home.lookups.map((l) => ({ key: l.key, ok: true, source: 'scraper', options: [nonstop(700, l.to, l.from, `${l.ret}T12:00`)] })), 0, Date.now())));
    expect(notices.map((n) => n.title)).toEqual(['Results ready: Paris']); // told afresh, not as a price drop
  });

  it('refuses to re-run a search that is still running', async () => {
    const { id } = (await (await call('/api/searches', { method: 'POST', as: CARTER, body: JSON.stringify(search) })).json()) as { id: string };
    expect((await call(`/api/searches/${id}/rerun`, { method: 'POST', as: CARTER })).status).toBe(409);
  });

  it('rechecks old prices when a finished search is opened, and shows that it is rechecking', async () => {
    const then = Date.now() - FRESH_MS - 60_000;
    const { id } = await createSearch(env.DB, CARTER, params({ buddyPass: false }), then);
    for (let step = 0; step < 2; step++) {
      const work = await claimWork(env.DB, 500, then); // the fare, then the flights home
      await ingest(env.DB, work.lookups.map((l) => ({ key: l.key, ok: true, source: 'scraper', options: [nonstop(900, l.from, l.to, `${l.date}T12:00`)] })), 0, then);
    }

    const res = await call(`/api/searches/${id}/recheck`, { method: 'POST', as: MOM }); // anyone in the family can open it
    expect(await res.json()).toEqual({ queued: 2 }); // the fare and its flights home
    expect(await (await call(`/api/searches/${id}`, { as: CARTER })).json()).toMatchObject({ status: 'running', rechecking: true });
    expect(await (await call(`/api/searches/${id}/recheck`, { method: 'POST', as: CARTER })).json()).toEqual({ queued: 0 });
  });

  it('does not call a fresh run a recheck, even after one', async () => {
    const { id } = (await (await call('/api/searches', { method: 'POST', as: CARTER, body: JSON.stringify(search) })).json()) as { id: string };
    expect(await (await call(`/api/searches/${id}`, { as: CARTER })).json()).toMatchObject({ status: 'running', rechecking: false });

    // Finished long ago, rechecked, finished again, then run afresh.
    const then = Date.now() - FRESH_MS - 60_000;
    const answer = async (at: number) => {
      const work = await claimWork(env.DB, 500, at);
      await ingest(env.DB, work.lookups.map((l) => ({ key: l.key, ok: true, source: 'scraper', options: [nonstop(900, l.from, l.to, `${l.date}T12:00`)] })), 0, at);
    };
    await env.DB.prepare('UPDATE lookups SET fetched_at = ?').bind(then).run();
    while ((await (await call(`/api/searches/${id}`, { as: CARTER })).json() as { status: string }).status === 'running') await answer(then);
    await call(`/api/searches/${id}/recheck`, { method: 'POST', as: CARTER });
    await answer(Date.now());
    await env.DB.prepare('UPDATE lookups SET fetched_at = ?').bind(then).run();
    expect((await call(`/api/searches/${id}/rerun`, { method: 'POST', as: CARTER })).status).toBe(200);
    expect(await (await call(`/api/searches/${id}`, { as: CARTER })).json()).toMatchObject({ status: 'running', rechecking: false });
  });
});

describe('scraper endpoints', () => {
  it('refuse a missing or wrong token', async () => {
    expect((await call('/api/scraper/work')).status).toBe(401);
    expect((await call('/api/scraper/work', { token: 'test-scraper-tokeX' })).status).toBe(401);
  });

  it('do not accept a family login in place of the token', async () => {
    expect((await call('/api/scraper/work', { as: CARTER })).status).toBe(401);
  });

  it('hand out work and take results back, finishing the search', async () => {
    const { id } = (await (await call('/api/searches', { method: 'POST', as: CARTER, body: JSON.stringify(search) })).json()) as { id: string };
    // A backup scraper asking only for work queued 15 minutes ago gets none of this fresh search.
    await env.DB.prepare('UPDATE lookups SET queued_at = ?').bind(Date.now() - 60_000).run(); // queued a minute ago
    const early = (await (await call('/api/scraper/work?limit=10&waited=15', { token: 'test-scraper-token' })).json()) as { lookups: unknown[] };
    expect(early.lookups).toEqual([]);
    const work = (await (await call('/api/scraper/work?limit=10', { token: 'test-scraper-token' })).json()) as {
      lookups: { key: string }[];
      serpapiRemaining: number;
    };
    expect(work.lookups).toHaveLength(1);
    expect(work.serpapiRemaining).toBe(200);

    const results = [{ key: work.lookups[0]!.key, ok: true, source: 'scraper', options: [nonstop(900, 'SLC', 'MAN', '2099-04-10T09:00')] }];
    const saved = await call('/api/scraper/results', { method: 'POST', token: 'test-scraper-token', body: JSON.stringify({ results }) });
    expect(await saved.json()).toEqual({ saved: 1 });

    // Then the flights home for that outbound.
    const home = (await (await call('/api/scraper/work?limit=10', { token: 'test-scraper-token' })).json()) as {
      lookups: { key: string; kind: string; via: string }[];
    };
    expect(home.lookups).toMatchObject([{ kind: 'back', via: 'DL100' }]);
    const back = [{ key: home.lookups[0]!.key, ok: true, source: 'scraper', options: [nonstop(900, 'MAN', 'SLC', '2099-04-20T11:00')] }];
    await call('/api/scraper/results', { method: 'POST', token: 'test-scraper-token', body: JSON.stringify({ results: back }) });

    const detail = (await (await call(`/api/searches/${id}`, { as: CARTER })).json()) as {
      status: string;
      results: { total: number; returnSegments: { from: string; dep: string }[] }[];
    };
    expect(detail.status).toBe('done');
    expect(detail.results[0]!.total).toBe(900);
    expect(detail.results[0]!.returnSegments).toMatchObject([{ from: 'MAN', dep: '2099-04-20T11:00' }]);
  });

  it('reject a malformed results body', async () => {
    const res = await call('/api/scraper/results', { method: 'POST', token: 'test-scraper-token', body: '{}' });
    expect(res.status).toBe(400);
  });
});

describe('push', () => {
  const b64url = (buf: ArrayBuffer) =>
    btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  /** What a phone's browser makes when someone allows notifications, keeping the private half for decrypting. */
  async function browserSubscription(endpoint: string) {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    const raw = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
    const auth = crypto.getRandomValues(new Uint8Array(16));
    return {
      endpoint,
      keys: { p256dh: b64url(raw.buffer), auth: b64url(auth.buffer) },
      phone: { privateKey: pair.privateKey, publicRaw: raw, auth },
    };
  }

  async function vapidEnv(): Promise<Env> {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    const jwk = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey;
    const pub = (await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer;
    return { ...(env as unknown as Env), VAPID_PUBLIC_KEY: b64url(pub), VAPID_PRIVATE_KEY: jwk.d! };
  }

  async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number): Promise<Uint8Array> {
    const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
  }

  const concat = (...parts: Uint8Array[]) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let i = 0;
    for (const p of parts) out.set(p, (i += p.length) - p.length);
    return out;
  };

  /**
   * Decrypts a push body the way a phone does, written straight from RFC 8291
   * section 3.4 and RFC 8188 section 2, independently of the library.
   */
  async function phoneDecrypts(body: Uint8Array, phone: Awaited<ReturnType<typeof browserSubscription>>['phone']): Promise<string> {
    const salt = body.slice(0, 16);
    const idlen = body[20]!;
    const serverPublic = body.slice(21, 21 + idlen);
    const ciphertext = body.slice(21 + idlen);
    const serverKey = await crypto.subtle.importKey('raw', serverPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    // workers-types spells the standard `public` member `$public`.
    const ecdhParams = { name: 'ECDH', public: serverKey } as unknown as SubtleCryptoDeriveKeyAlgorithm;
    const ecdh = new Uint8Array(await crypto.subtle.deriveBits(ecdhParams, phone.privateKey, 256));
    const enc = new TextEncoder();
    const ikm = await hkdf(phone.auth, ecdh, concat(enc.encode('WebPush: info\0'), phone.publicRaw, serverPublic), 32);
    const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
    const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
    const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, ciphertext));
    const end = plain.lastIndexOf(2); // last-record delimiter, then zero padding
    return new TextDecoder().decode(plain.slice(0, end));
  }

  it('rejects something that is not a push subscription', async () => {
    const res = await call('/api/push', { method: 'POST', as: CARTER, body: JSON.stringify({ endpoint: 'http://insecure' }) });
    expect(res.status).toBe(400);
  });

  it('sends an encrypted, signed notification to each of the owner’s phones only', async () => {
    const sub = await browserSubscription('https://fcm.googleapis.com/fcm/send/abc');
    expect((await call('/api/push', { method: 'POST', as: CARTER, body: JSON.stringify(sub) })).status).toBe(200);
    await call('/api/push', { method: 'POST', as: MOM, body: JSON.stringify(await browserSubscription('https://web.push.apple.com/mom')) });

    const sent: { url: string; headers: Headers; body: Uint8Array }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      sent.push({ url, headers: new Headers(init.headers), body: new Uint8Array(init.body as ArrayBuffer) });
      return new Response(null, { status: 201 });
    }) as unknown as typeof fetch;

    const vapid = await vapidEnv();
    const n = await sendNotices(vapid, [{ owner: CARTER, title: 'Price drop', body: 'Now $500', url: '/#/search/x' }], fake);
    expect(n).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe(sub.endpoint);
    expect(sent[0]!.headers.get('Authorization')).toMatch(new RegExp(`^vapid t=.+, k=${vapid.VAPID_PUBLIC_KEY}$`));
    expect(sent[0]!.headers.get('Content-Encoding')).toBe('aes128gcm');
    expect(new TextDecoder().decode(sent[0]!.body)).not.toContain('Price drop');
    expect(JSON.parse(await phoneDecrypts(sent[0]!.body, sub.phone))).toEqual({ title: 'Price drop', body: 'Now $500', url: '/#/search/x' });
  });

  it('forgets a phone the push service says is gone', async () => {
    const sub = await browserSubscription('https://web.push.apple.com/gone');
    await call('/api/push', { method: 'POST', as: CARTER, body: JSON.stringify(sub) });
    const gone = (async () => new Response(null, { status: 410 })) as unknown as typeof fetch;
    expect(await sendNotices(await vapidEnv(), [{ owner: CARTER, title: 't', body: 'b', url: '/' }], gone)).toBe(0);
    const left = await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').first<{ n: number }>();
    expect(left!.n).toBe(0);
  });

  it('lets a person unsubscribe only their own phone', async () => {
    const sub = await browserSubscription('https://web.push.apple.com/x');
    await call('/api/push', { method: 'POST', as: CARTER, body: JSON.stringify(sub) });
    await call('/api/push', { method: 'DELETE', as: MOM, body: JSON.stringify({ endpoint: sub.endpoint }) });
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').first<{ n: number }>())!.n).toBe(1);
    await call('/api/push', { method: 'DELETE', as: CARTER, body: JSON.stringify({ endpoint: sub.endpoint }) });
    expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').first<{ n: number }>())!.n).toBe(0);
  });
});
