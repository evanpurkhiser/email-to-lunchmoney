import {cloudflareTest, readD1Migrations} from '@cloudflare/vitest-plugin';
import {defineConfig} from 'vitest/config';

import path from 'node:path';

export default defineConfig({
  resolve: {tsconfigPaths: true},
  plugins: [
    cloudflareTest(async () => ({
      config: true,
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations(
            path.join(import.meta.dirname, 'migrations'),
          ),
          INGEST_TOKEN: 'test-token-12345',
        },
      },
    })),
  ],
  test: {setupFiles: ['./test/apply-migrations.ts']},
});
