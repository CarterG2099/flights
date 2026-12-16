import { createExecutionContext, env, waitOnExecutionContext } from 'cloudflare:test';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useAccessKeys } from '../src/auth';
import type { Env } from '../src/env';
import worker from '../src/index';

/**
 * An AI app adding Flights as a connector, the way Claude, ChatGPT and Gemini
 * do it: register, send the person to /authorize, trade the code for a token,
 * then call tools on /mcp with it.
 */

const SITE = 'https://flights.cartergividen.com';
const CARTER = 'carter@example.com';
const MOM = 'mom@example.com';
const APP_REDIRECT = 'https://ai-app.example/callback';

let sign: (email: string) => Promise<string>;

beforeAll(async () => {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  useAccessKeys(createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' }] }));
  sign = (email) =>
    new SignJWT({ email })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer('https://family.cloudflareaccess.com')
      .setAudience('test-aud')
      .setExpirationTime('1h')
      .sign(privateKey);
});

afterAll(() => useAccessKeys(null));

beforeEach(async () => {
  await env.DB.batch(
    ['searches', 'search_lookups', 'lookups', 'push_subscriptions', 'serpapi_usage'].map((t) => env.DB.prepare(`DELETE FROM ${t}`)),
  );
  // Starting the scraper calls GitHub; answer as GitHub would, without leaving the test.
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(null, { status: 204 }));
});

afterEach(() => vi.restoreAllMocks());

async function send(path: string, init: RequestInit = {}, envOverride: Partial<Env> = {}): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await worker.fetch(new Request(`${SITE}${path}`, { redirect: 'manual', ...init }), { ...(env as unknown as Env), ...envOverride }, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function register(name = 'Test AI'): Promise<string> {
  const res = await send('/oauth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: name, redirect_uris: [APP_REDIRECT], token_endpoint_auth_method: 'none' }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

/** The person's visit to /authorize, signed in through Access, up to the consent page. */
async function openConsent(clientId: string, as: string | null = CARTER) {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: APP_REDIRECT,
    state: 'xyz',
    scope: 'flights',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource: `${SITE}/mcp`,
  });
  const headers = new Headers();
  if (as) headers.set('Cf-Access-Jwt-Assertion', await sign(as));
  const res = await send(`/authorize?${q}`, { headers });
  return { res, verifier, headers };
}

async function decide(page: Response, headers: Headers, decision: 'approve' | 'deny'): Promise<Response> {
  const html = await page.text();
  const handle = html.match(/name="handle" value="([^"]+)"/)![1]!;
  const cookie = page.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const form = new Headers(headers);
  form.set('Cookie', cookie);
  form.set('Content-Type', 'application/x-www-form-urlencoded');
  return send('/authorize', { method: 'POST', headers: form, body: new URLSearchParams({ handle, decision }).toString() });
}

/** The whole connect flow, ending with an access token for `as`. */
async function connect(as = CARTER): Promise<string> {
  const clientId = await register();
  const { res, verifier, headers } = await openConsent(clientId, as);
  expect(res.status).toBe(200);
  const back = await decide(res, headers, 'approve');
  expect(back.status).toBe(302);
  const to = new URL(back.headers.get('Location')!);
  expect(`${to.origin}${to.pathname}`).toBe(APP_REDIRECT);
  expect(to.searchParams.get('state')).toBe('xyz');
  const token = await send('/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: to.searchParams.get('code')!,
      redirect_uri: APP_REDIRECT,
      client_id: clientId,
      code_verifier: verifier,
      resource: `${SITE}/mcp`,
    }).toString(),
  });
  expect(token.status).toBe(200);
  return ((await token.json()) as { access_token: string }).access_token;
}

let nextId = 1;
async function rpc(token: string, method: string, params?: unknown, envOverride: Partial<Env> = {}) {
  const res = await send(
    '/mcp',
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
    },
    envOverride,
  );
  return { status: res.status, body: res.status === 200 ? ((await res.json()) as { result?: any; error?: { code: number; message: string } }) : null };
}

async function tool(token: string, name: string, args: unknown = {}) {
  const { body } = await rpc(token, 'tools/call', { name, arguments: args });
  const result = body!.result as { content: { text: string }[]; isError?: boolean };
  return { isError: result.isError === true, text: result.content[0]!.text, data: result.isError ? null : JSON.parse(result.content[0]!.text) };
}

const search = { origins: ['SLC'], destinations: ['MAN'], leave: { mode: 'exact', date: '2099-04-10' }, ret: { mode: 'exact', date: '2099-04-20' } };

describe('finding the connector', () => {
  it('tells an app with no token where to sign in', async () => {
    const res = await send('/mcp', { method: 'POST', body: '{}' });
    expect(res.status).toBe(401);
    expect(res.headers.get('WWW-Authenticate')).toContain('/.well-known/oauth-protected-resource');

    const resource = (await (await send('/.well-known/oauth-protected-resource/mcp')).json()) as Record<string, unknown>;
    expect(resource.resource).toBe(`${SITE}/mcp`);
    expect(resource.authorization_servers).toEqual([SITE]);

    const server = (await (await send('/.well-known/oauth-authorization-server')).json()) as Record<string, unknown>;
    expect(server.authorization_endpoint).toBe(`${SITE}/authorize`);
    expect(server.token_endpoint).toBe(`${SITE}/oauth/token`);
    expect(server.registration_endpoint).toBe(`${SITE}/oauth/register`);
  });

  it('turns away a made-up token', async () => {
    expect((await rpc('not-a-real-token', 'tools/list')).status).toBe(401);
  });
});

describe('connecting an app', () => {
  it('only shows the consent page to a family member signed in through Access', async () => {
    const clientId = await register();
    expect((await openConsent(clientId, null)).res.status).toBe(403);
    expect((await openConsent(clientId, 'stranger@example.com')).res.status).toBe(403);
    expect((await openConsent(clientId, MOM)).res.status).toBe(200);
  });

  it("says who it acts as and where access goes, with the app's own name made harmless", async () => {
    const clientId = await register('<script>alert(1)</script>Evil');
    const { res } = await openConsent(clientId);
    const html = await res.text();
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&#60;script&#62;');
    expect(html).toContain(CARTER);
    expect(html).toContain('ai-app.example');
    expect(html).toContain('the name is not checked');
    expect(res.headers.get('X-Frame-Options') ?? res.headers.get('Content-Security-Policy')).toBeTruthy();
  });

  it('sends Deny back to the app as access_denied, with no code', async () => {
    const clientId = await register();
    const { res, headers } = await openConsent(clientId);
    const back = await decide(res, headers, 'deny');
    const to = new URL(back.headers.get('Location')!);
    expect(to.searchParams.get('error')).toBe('access_denied');
    expect(to.searchParams.get('code')).toBeNull();
  });

  it('refuses an approval posted without the page it came from', async () => {
    const clientId = await register();
    const { res, headers } = await openConsent(clientId);
    await res.text();
    const form = new Headers(headers);
    form.set('Content-Type', 'application/x-www-form-urlencoded');
    const forged = await send('/authorize', { method: 'POST', headers: form, body: 'handle=guess&decision=approve' });
    expect(forged.status).toBe(400);
    expect(forged.headers.get('Location')).toBeNull();
  });
});

describe('the connector', () => {
  it('introduces itself and lists its tools', async () => {
    const token = await connect();
    const init = await rpc(token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    expect(init.body!.result.protocolVersion).toBe('2025-06-18');
    expect(init.body!.result.capabilities).toEqual({ tools: {} });
    expect((await rpc(token, 'initialize', { protocolVersion: '1999-01-01' })).body!.result.protocolVersion).toBe('2025-11-25');

    const tools = (await rpc(token, 'tools/list')).body!.result.tools as { name: string; annotations: { readOnlyHint: boolean } }[];
    expect(tools.map((t) => t.name)).toEqual([
      'find_places',
      'estimate_search',
      'create_search',
      'list_searches',
      'get_search',
      'rerun_search',
      'delete_search',
    ]);
    const readOnly = tools.filter((t) => t.annotations.readOnlyHint).map((t) => t.name);
    expect(readOnly).toEqual(['find_places', 'estimate_search', 'list_searches', 'get_search']);
  });

  it('turns a place name into the codes and keys a search takes', async () => {
    const token = await connect();
    const colombia = (await tool(token, 'find_places', { query: 'colombia' })).data as { pick: string; name: string; detail: string }[];
    expect(colombia[0]).toMatchObject({ pick: 'country:CO', name: 'Colombia' });
    const slc = (await tool(token, 'find_places', { query: 'slc' })).data as { pick: string }[];
    expect(slc[0]!.pick).toBe('SLC');
  });

  it('estimates, starts, lists and reads a search as the person who connected', async () => {
    const token = await connect();
    const estimate = await tool(token, 'estimate_search', search);
    expect(estimate.data.lookups).toBeGreaterThan(0);
    expect((await tool(token, 'estimate_search', { destinations: ['MAN'] })).isError).toBe(true);

    const created = (await tool(token, 'create_search', search)).data as { id: string; link: string };
    expect(created.link).toBe(`${SITE}/#/search/${created.id}`);

    const list = (await tool(token, 'list_searches')).data as { id: string; owner: string; link: string }[];
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: created.id, owner: CARTER, link: created.link });

    const one = (await tool(token, 'get_search', { id: created.id })).data as { status: string; results: unknown[]; totalResults: number };
    expect(one.status).toBe('running');
    expect(one.totalResults).toBe(0);

    const again = await tool(token, 'rerun_search', { id: created.id });
    expect(again.isError).toBe(true);
    expect(again.text).toBe('Already running');
  });

  it('labels each trip with where its airports are, and keeps to the limit asked for', async () => {
    const token = await connect();
    const { id } = (await tool(token, 'create_search', search)).data as { id: string };
    const trip = { kind: 'cash', from: 'SLC', to: 'BAQ', depart: '2099-04-10', ret: '2099-04-20', perPerson: 500, total: 500 };
    const results = Array.from({ length: 12 }, (_, i) => ({ ...trip, perPerson: 500 + i }));
    await env.DB.prepare('UPDATE searches SET results = ?').bind(JSON.stringify(results)).run();

    const read = (await tool(token, 'get_search', { id })).data as { results: Record<string, unknown>[]; totalResults: number };
    expect(read.totalResults).toBe(12);
    expect(read.results).toHaveLength(10);
    expect(read.results[0]).toMatchObject({ from: 'SLC', fromPlace: 'Salt Lake City, Utah', toPlace: 'Barranquilla, Colombia' });
    expect(((await tool(token, 'get_search', { id, limit: 3 })).data as { results: unknown[] }).results).toHaveLength(3);
  });

  it("lets only a search's owner delete it", async () => {
    const carter = await connect(CARTER);
    const mom = await connect(MOM);
    const { id } = (await tool(carter, 'create_search', search)).data as { id: string };

    const refused = await tool(mom, 'delete_search', { id });
    expect(refused).toMatchObject({ isError: true, text: 'Only the person who made a search can delete it' });
    expect(await tool(carter, 'delete_search', { id })).toMatchObject({ isError: false, data: { deleted: true } });
    expect((await tool(carter, 'get_search', { id })).text).toBe('No such search');
  });

  it("can't be steered to another API path through a search id", async () => {
    const token = await connect();
    const sneaky = await tool(token, 'get_search', { id: '../me' });
    expect(sneaky).toMatchObject({ isError: true, text: 'Not found' });
  });

  it('cuts off an app once its person is taken off the family list', async () => {
    const token = await connect(MOM);
    expect((await rpc(token, 'tools/list')).status).toBe(200);
    expect((await rpc(token, 'tools/list', undefined, { ALLOWED_EMAILS: CARTER })).status).toBe(403);
  });

  it('answers protocol mistakes the way MCP expects', async () => {
    const token = await connect();
    expect((await rpc(token, 'no/such/method')).body!.error!.code).toBe(-32601);
    expect((await rpc(token, 'tools/call', { name: 'book_flight' })).body!.error!.code).toBe(-32602);
    expect((await rpc(token, 'ping')).body!.result).toEqual({});

    const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const note = await send('/mcp', { method: 'POST', headers: auth, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
    expect(note.status).toBe(202);
    expect((await send('/mcp', { method: 'POST', headers: auth, body: 'nope' })).status).toBe(400);
    expect((await send('/mcp', { method: 'GET', headers: auth })).status).toBe(405);
  });
});

describe('the site, unchanged', () => {
  it('still serves the family API to Access, and the scraper endpoints to the scraper', async () => {
    const me = await send('/api/me', { headers: { 'Cf-Access-Jwt-Assertion': await sign(CARTER) } });
    expect(me.status).toBe(200);
    expect((await send('/api/me')).status).toBe(403);
    expect((await send('/api/scraper/work', { headers: { Authorization: 'Bearer test-scraper-token' } })).status).toBe(200);
  });
});
