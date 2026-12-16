import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';

export interface Env {
  DB: D1Database;
  /** AI connector logins: clients, grants and tokens, stored hashed by the OAuth library. */
  OAUTH_KV: KVNamespace;
  /** Added by the OAuth library on every request it passes to the site. */
  OAUTH_PROVIDER: OAuthHelpers;
  ASSETS: Fetcher;
  /** e.g. `gividens.cloudflareaccess.com` */
  ACCESS_TEAM_DOMAIN: string;
  /** The Access application's audience tag. */
  ACCESS_AUD: string;
  /** Comma-separated; must match the Access policy. */
  ALLOWED_EMAILS: string;
  SCRAPER_TOKEN: string;
  /** base64url P-256 public key the browser subscribes with (65 raw bytes). */
  VAPID_PUBLIC_KEY: string;
  /** The matching private key, base64url (the JWK `d` value). */
  VAPID_PRIVATE_KEY: string;
  /** `mailto:` address push services can contact. */
  VAPID_CONTACT: string;
  /** Fine-grained GitHub token with Actions read/write on the flights repo only. Unset locally, so nothing is started. */
  GITHUB_TOKEN?: string;
  /** Local development only (.dev.vars): who you are when there is no Access in front. */
  DEV_USER_EMAIL?: string;
}
