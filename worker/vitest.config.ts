import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

/**
 * Every test runs inside workerd with a real local D1, so the SQL is what
 * gets tested, not a fake of it. Secrets and vars are test values; nothing
 * here can reach Cloudflare or a push service.
 */
export default defineConfig(async () => {
  const migrations = await readD1Migrations('./migrations');
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            ACCESS_TEAM_DOMAIN: 'family.cloudflareaccess.com',
            ACCESS_AUD: 'test-aud',
            ALLOWED_EMAILS: 'carter@example.com,mom@example.com',
            SCRAPER_TOKEN: 'test-scraper-token',
            VAPID_PUBLIC_KEY: 'test-public-key',
            VAPID_PRIVATE_KEY: '',
            VAPID_CONTACT: 'mailto:test@example.com',
          },
        },
      }),
    ],
    test: {
      include: ['test/**/*.test.ts'],
      setupFiles: ['./test/setup.ts'],
    },
  };
});
