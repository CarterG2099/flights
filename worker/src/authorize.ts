import { AuthorizationError, CimdFetchError, type ConsentDescription } from '@cloudflare/workers-oauth-provider';
import { familyMember } from './auth';
import type { Env } from './env';

/** Everything an AI app tells us about itself is chosen by whoever registered it. */
const escape = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

function page(status: number, title: string, body: string, headers = new Headers()): Response {
  headers.set('Content-Type', 'text/html; charset=utf-8');
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title><link rel="stylesheet" href="/styles.css"></head>
<body><main id="app"><h1>${escape(title)}</h1>${body}</main></body></html>`;
  return new Response(html, { status, headers });
}

function consentPage(d: ConsentDescription, handle: string, me: string, headers: Headers): Response {
  const name = escape(d.clientName);
  const who = d.clientDomain
    ? `<p>Published by <strong>${escape(d.clientDomain)}</strong>.</p>`
    : '<p class="muted">This app named itself; the name is not checked.</p>';
  const local = d.redirectIsLoopback
    ? '<p><strong>This sends access to a program on your computer.</strong> Only allow it if you just started connecting from it.</p>'
    : '';
  return page(
    200,
    `Connect ${d.clientName} to Flights?`,
    `${who}
<p>It will act as <strong>${escape(me)}</strong>: it can see the family's searches and their fares, start new searches and watches, re-run them, and delete yours.</p>
<p>Access goes to <strong>${escape(d.redirectHost)}</strong>.</p>
${local}
<form method="post">
  <input type="hidden" name="handle" value="${escape(handle)}">
  <p><button name="decision" value="approve">Allow</button> <button name="decision" value="deny" class="secondary">Deny</button></p>
</form>`,
    headers,
  );
}

/**
 * The page an AI app sends you to when you add Flights as a connector. It sits
 * behind Cloudflare Access like the rest of the site, so you have already
 * signed in with Google by the time it asks whether to allow the app.
 */
export async function authorize(req: Request, env: Env): Promise<Response> {
  const me = await familyMember(req, env);
  if (!me) return page(403, 'Family only', '<p>Sign in with the Google account you use for Flights, then try connecting again.</p>');
  const oauth = env.OAUTH_PROVIDER;
  try {
    if (req.method === 'GET') {
      const request = await oauth.parseAuthRequest(req);
      const details = await oauth.describeConsent(request);
      const consent = await oauth.beginConsent(request);
      return consentPage(details, consent.handle, me, consent.headers);
    }
    if (req.method === 'POST') {
      const form = await req.formData();
      const handle = String(form.get('handle') ?? '');
      if (form.get('decision') !== 'approve') {
        const denied = await oauth.denyConsent(req, handle);
        return new Response(null, { status: 302, headers: denied.headers });
      }
      const approved = await oauth.approveConsent(req, handle, { scope: ['flights'] });
      const { redirectTo } = await oauth.completeAuthorization({
        request: approved.request,
        userId: me,
        metadata: {},
        scope: ['flights'],
        props: { email: me },
      });
      approved.headers.set('Location', redirectTo);
      return new Response(null, { status: 302, headers: approved.headers });
    }
    return page(405, 'Not allowed', '');
  } catch (error) {
    if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
    if (error instanceof AuthorizationError) return page(400, 'Could not connect', `<p>${escape(error.description)} Start connecting again from the app.</p>`);
    if (error instanceof CimdFetchError) return page(400, 'Could not connect', '<p>The app could not be checked. Try again later.</p>');
    throw error;
  }
}
