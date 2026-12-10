import {applyD1Migrations, type D1Migration} from 'cloudflare:test';
import {env} from 'cloudflare:workers';

// Setup files run outside isolated storage, and may be run multiple times.
// `applyD1Migrations()` only applies migrations that haven't already been
// applied, therefore it is safe to call this function here.
const {TEST_MIGRATIONS} = env as Env & {TEST_MIGRATIONS: D1Migration[]};
await applyD1Migrations(env.DB, TEST_MIGRATIONS);
