// @ts-expect-error plain JS module served to the browser as-is; the picker and the AI search the same way
import { chipLabel, detail, suggest, whereIs } from '../public/places.js';
import { familyApi } from './api';
import { onFamilyList } from './auth';
import { SITE } from './config';
import type { Env } from './env';
import { DATA } from './places';
import type { Itinerary } from './types';

/**
 * The AI connector: an MCP server, the protocol Claude, ChatGPT and Gemini
 * use to call tools on other sites. Each call is a single JSON request and
 * answer, so nothing is kept between calls. The tools go through the same
 * family API the site uses, as whoever connected the app.
 */

/** Versions this server speaks; an app asking for another gets the newest. */
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];

const PICKS = {
  type: 'array',
  items: { type: 'string' },
  description:
    'Airport codes like "SLC", or place keys from find_places like "state:US-UT", "country:CO", "continent:SA" or "anywhere". A place covers all its airports.',
};

const DATE_RULE = {
  type: 'object',
  description:
    'Which days. mode "exact": date plus or minus flex days. mode "range": every day from start to end. mode "months": every day of the listed months. weekdays narrows any mode to those days of the week (0 Sunday to 6 Saturday); leave it out for every day.',
  properties: {
    mode: { type: 'string', enum: ['exact', 'range', 'months'] },
    date: { type: 'string', description: 'YYYY-MM-DD, for exact' },
    flex: { type: 'integer', minimum: 0, maximum: 3, description: 'Days either side of date, for exact' },
    start: { type: 'string', description: 'YYYY-MM-DD, for range' },
    end: { type: 'string', description: 'YYYY-MM-DD, for range' },
    months: { type: 'array', items: { type: 'string' }, description: 'YYYY-MM each, for months' },
    weekdays: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 6 } },
  },
  required: ['mode'],
};

const SEARCH = {
  type: 'object',
  properties: {
    name: { type: 'string', description: 'A short name; made up from the places if left out' },
    origins: { ...PICKS, description: `Where to fly from. ${PICKS.description}` },
    destinations: { ...PICKS, description: `Where to fly to. ${PICKS.description}` },
    tripType: { type: 'string', enum: ['rt', 'ow'], description: 'Round trip (default) or one way' },
    leave: DATE_RULE,
    ret: { ...DATE_RULE, description: `When to come back, for a round trip. ${DATE_RULE.description}` },
    minNights: { type: 'integer', minimum: 1, maximum: 365 },
    maxNights: { type: 'integer', minimum: 1, maximum: 365 },
    maxStops: { type: 'integer', minimum: 0, maximum: 2 },
    maxHours: { type: 'integer', minimum: 1, maximum: 60, description: 'Longest flying time each way, layovers included' },
    hideSlow: {
      type: 'boolean',
      description: "Leave out trips over twice the route's fastest or with more than one overnight layover. Default true",
    },
    hubBufferMin: {
      type: 'integer',
      minimum: 0,
      maximum: 720,
      description: 'Buddy pass: minutes at the hub between the Southwest standby flight and the paid flight, each way. Default 60',
    },
    travelers: { type: 'integer', minimum: 1, maximum: 9, description: 'Default 1' },
    buddyPass: {
      type: 'boolean',
      description: 'Also try flying Southwest standby on a buddy pass for part or all of the trip; see standby',
    },
    standby: {
      type: 'array',
      items: { type: 'string', enum: ['first', 'middle', 'last', 'whole'] },
      description:
        'Buddy pass: where the Southwest standby can go. first: home to a hub, then a ticket on. middle: a ticket to a hub, standby to another, a ticket on. last: a ticket to a hub, then standby to the destination. whole: standby all the way, free. Every change counts as a stop. Default all four',
    },
    home: { type: 'string', description: 'Airport code buddy-pass trips start and end at; default SLC' },
    hubs: { type: 'array', items: { type: 'string' }, description: 'Southwest airports where standby meets a paid ticket; leave out for the usual ones' },
    watch: { type: 'boolean', description: 'Keep re-running and send a phone alert when the price drops' },
    targetPrice: { type: 'integer', minimum: 1, description: 'For a watch: always alert at or under this per-person price, in dollars' },
  },
  required: ['destinations', 'leave'],
};

const ID = { type: 'object', properties: { id: { type: 'string', description: 'The search id from list_searches or create_search' } }, required: ['id'] };

const TOOLS = [
  {
    name: 'find_places',
    title: 'Find airports and places',
    description:
      'Look up airport codes and place keys by name: a city, airport, state, country or continent. Use it to turn what someone says ("somewhere in Colombia", "Boise") into origins and destinations.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'estimate_search',
    title: 'Estimate a search',
    description:
      'Check a search without starting it: says what is wrong with it, or how many fare lookups it needs. Each lookup takes a few seconds, and there is a limit per search. Run this before create_search.',
    inputSchema: SEARCH,
    annotations: { readOnlyHint: true },
  },
  {
    name: 'create_search',
    title: 'Start a search',
    description:
      'Start a fare search for the family. It runs in the background for minutes to hours; check on it with get_search. Tell the person the estimate first.',
    inputSchema: SEARCH,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
  {
    name: 'list_searches',
    title: 'List searches',
    description: "The family's searches, newest first, with who made each, whether it is running, and its cheapest price per person so far.",
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_search',
    title: 'Get search results',
    description: "One search's progress and its cheapest trips, with prices per person, dates, airlines, stops and a Google Flights link to book.",
    inputSchema: { ...ID, properties: { ...ID.properties, limit: { type: 'integer', minimum: 1, maximum: 50, description: 'How many trips; default 10' } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'rerun_search',
    title: 'Run a search again',
    description: 'Look up fresh prices for a finished search.',
    inputSchema: ID,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: 'delete_search',
    title: 'Delete a search',
    description: 'Delete a search you made. Ask first; it cannot be undone.',
    inputSchema: ID,
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  },
];

type Props = { email: string };
type Args = Record<string, unknown>;

class ToolError extends Error {}

const link = (id: string) => `${SITE}/#/search/${id}`;

/** One family API request as the person who connected the app. */
async function api(env: Env, ctx: ExecutionContext, me: string, method: string, path: string, payload?: unknown): Promise<unknown> {
  const init: RequestInit = { method };
  if (payload !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(payload);
  }
  const res = await familyApi(new Request(`${SITE}${path}`, init), env, ctx, me);
  const data = res.status === 204 ? null : await res.json();
  if (!res.ok) throw new ToolError((data as { error?: string } | null)?.error ?? `Failed with ${res.status}`);
  return data;
}

const searchPath = (args: Args) => `/api/searches/${encodeURIComponent(String(args.id ?? ''))}`;

/** A trip as the AI should read it: the codes with where they are, since nobody knows them all. */
function trip(t: Itinerary) {
  return { ...t, fromPlace: whereIs(DATA, t.from) as string, toPlace: whereIs(DATA, t.to) as string };
}

async function callTool(name: string, args: Args, env: Env, ctx: ExecutionContext, me: string): Promise<unknown> {
  switch (name) {
    case 'find_places':
      return (suggest(DATA, String(args.query ?? ''), { limit: 10 }) as string[]).map((pick) => ({
        pick,
        name: chipLabel(DATA, pick) as string,
        detail: detail(DATA, pick) as string,
      }));
    case 'estimate_search':
      return api(env, ctx, me, 'POST', '/api/estimate', args);
    case 'create_search': {
      const { id } = (await api(env, ctx, me, 'POST', '/api/searches', args)) as { id: string };
      return { id, link: link(id) };
    }
    case 'list_searches': {
      const rows = (await api(env, ctx, me, 'GET', '/api/searches')) as { id: string }[];
      return rows.map((r) => ({ ...r, link: link(r.id) }));
    }
    case 'get_search': {
      const s = (await api(env, ctx, me, 'GET', searchPath(args))) as { id: string; results: Itinerary[] };
      const limit = Math.min(50, Math.max(1, Number(args.limit) || 10));
      return { ...s, results: s.results.slice(0, limit).map(trip), totalResults: s.results.length, link: link(s.id) };
    }
    case 'rerun_search':
      return api(env, ctx, me, 'POST', `${searchPath(args)}/rerun`);
    case 'delete_search':
      await api(env, ctx, me, 'DELETE', searchPath(args));
      return { deleted: true };
    default:
      return undefined;
  }
}

const reply = (id: unknown, result: unknown) => Response.json({ jsonrpc: '2.0', id, result });
const fail = (id: unknown, code: number, message: string, status = 200) =>
  Response.json({ jsonrpc: '2.0', id, error: { code, message } }, { status });

export const mcp = {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // What /authorize stored with the grant; the library has already checked the token.
    const me = (ctx.props as Props).email;
    if (!onFamilyList(env, me)) return Response.json({ error: 'No longer on the family list' }, { status: 403 });
    if (req.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });

    let msg: { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: Args };
    try {
      msg = await req.json();
    } catch {
      return fail(null, -32700, 'Not JSON', 400);
    }
    if (typeof msg !== 'object' || msg === null || Array.isArray(msg) || msg.jsonrpc !== '2.0') {
      return fail(null, -32600, 'Expected one JSON-RPC 2.0 message', 400);
    }
    // Notifications and answers to our (nonexistent) requests need no reply.
    if (msg.id === undefined || typeof msg.method !== 'string') return new Response(null, { status: 202 });
    const params = msg.params ?? {};

    switch (msg.method) {
      case 'initialize': {
        const asked = String(params.protocolVersion ?? '');
        return reply(msg.id, {
          protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: 'flights', title: 'Gividen family flights', version: '1.0.0' },
          instructions:
            'Finds cheap flights for the Gividen family, including Southwest buddy-pass standby legs. Turn place names into codes with find_places, check a search with estimate_search, then start it with create_search. Searches run in the background; check back with get_search. Dates are YYYY-MM-DD.',
        });
      }
      case 'ping':
        return reply(msg.id, {});
      case 'tools/list':
        return reply(msg.id, { tools: TOOLS });
      case 'tools/call': {
        const name = String(params.name ?? '');
        if (!TOOLS.some((t) => t.name === name)) return fail(msg.id, -32602, `No tool called ${name}`);
        const args = typeof params.arguments === 'object' && params.arguments !== null ? (params.arguments as Args) : {};
        try {
          const result = await callTool(name, args, env, ctx, me);
          return reply(msg.id, { content: [{ type: 'text', text: JSON.stringify(result) }] });
        } catch (error) {
          if (!(error instanceof ToolError)) throw error;
          return reply(msg.id, { content: [{ type: 'text', text: error.message }], isError: true });
        }
      }
      default:
        return fail(msg.id, -32601, `Unknown method ${msg.method}`);
    }
  },
};
