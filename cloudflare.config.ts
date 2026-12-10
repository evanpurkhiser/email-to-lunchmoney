import {bindings, defineConfig, triggers} from 'cf/config';

export default defineConfig({
  worker: {
    name: 'email-to-lunchmoney',
    compatibilityDate: '2025-07-05',
    compatibilityFlags: ['nodejs_als'],
    entrypoint: 'src/index.ts',
    observability: {
      enabled: true,
    },
    triggers: [
      triggers.scheduled({
        schedule: '*/30 * * * *',
      }),
    ],
    env: {
      DB: bindings.d1({
        name: 'email-to-lunchmoney',
        id: process.env.DATABASE_ID ?? 'YOUR_DATABASE_ID_HERE',
      }),
      CF_VERSION_METADATA: bindings.versionMetadata(),
    },
  },
});
