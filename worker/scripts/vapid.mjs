// Prints a fresh VAPID key pair for web push, in the format the Worker expects.
//   node scripts/vapid.mjs
const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
console.log(`VAPID_PUBLIC_KEY  (wrangler.jsonc vars): ${b64url(raw)}`);
console.log(`VAPID_PRIVATE_KEY (wrangler secret):     ${jwk.d}`);
