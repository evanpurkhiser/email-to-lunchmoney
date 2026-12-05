import {
  captureException,
  consoleLoggingIntegration,
  withSentry,
} from '@sentry/cloudflare';
import {Hono} from 'hono';
import {bearerAuth} from 'hono/bearer-auth';
import type {Email} from 'postal-mime';
import PostalMime from 'postal-mime';

import {getErrorDetails} from './error-details';
import {processActions} from './lunchmoney';
import {cleanupNotifiedActions} from './old-action-cleanup';
import {checkOldActionEntries} from './old-actions-checker';
import {DEFAULT_EMAIL_PROCESSORS} from './processors';
import type {EmailProcessor, LunchMoneyAction} from './types';

let EMAIL_PROCESSORS: EmailProcessor[] = [...DEFAULT_EMAIL_PROCESSORS];

/**
 * Used in tests. replaces all email processors
 */
export function overrideProcessors(processors: EmailProcessor[]) {
  EMAIL_PROCESSORS = processors;
}

/**
 * Records a LunchMoney actions to the database
 */
function recordAction(action: LunchMoneyAction, source: string, env: Env) {
  return env.DB.prepare('INSERT INTO lunchmoney_actions (source, action) VALUES (?, ?)')
    .bind(source, JSON.stringify(action))
    .run();
}

/**
 * Processes an email, returning false if any matching processor failed
 */
async function processEmail(email: Email, env: Env) {
  console.log(`Processing email from: ${email.from?.address}`);

  const processors = EMAIL_PROCESSORS.filter(processor => processor.matchEmail(email));

  if (processors.length === 0) {
    const error = new Error('No processor matching email');
    captureException(error, {
      extra: {
        from: email.from?.address,
        subject: email.subject,
      },
    });
    console.error(`No processor matching email from: ${email.from?.address}`);
  }

  const results = processors.map(async processor => {
    try {
      const action = await processor.process(email, env);
      if (action !== null) {
        await recordAction(action, processor.identifier, env);
      }

      return true;
    } catch (error) {
      captureException(error);
      console.error('Failed to process email', {
        processor: processor.identifier,
        error: getErrorDetails(error),
      });

      return false;
    }
  });

  const succeeded = await Promise.all(results);
  return succeeded.every(Boolean);
}

/**
 * Records an email's Message-ID, returning false if it was already recorded
 */
async function recordReceivedEmail(messageId: string, env: Env) {
  const result = await env.DB.prepare(
    'INSERT INTO received_emails (message_id) VALUES (?) ON CONFLICT DO NOTHING',
  )
    .bind(messageId)
    .run();

  return result.meta.changes > 0;
}

/**
 * Forgets an email's Message-ID, so a later resend processes it again
 */
function forgetReceivedEmail(messageId: string, env: Env) {
  return env.DB.prepare('DELETE FROM received_emails WHERE message_id = ?')
    .bind(messageId)
    .run();
}

/**
 * Process a base64-encoded raw email
 */
async function processRawEmail(base64Content: string, env: Env) {
  const decodedRaw = atob(base64Content);
  const email = await PostalMime.parse(decodedRaw);

  // The Apps Script forwards every message of a thread each time a new one
  // arrives, so earlier messages come in again.
  if (email.messageId && !(await recordReceivedEmail(email.messageId, env))) {
    console.log(`Skipping already received email: ${email.messageId}`);
    return;
  }

  const processed = await processEmail(email, env);

  // A failed email stays retryable by relabeling its thread
  if (!processed && email.messageId) {
    await forgetReceivedEmail(email.messageId, env);
  }
}

// Create Hono app with Env types
const app = new Hono<{Bindings: Env}>();

// Apply authentication middleware to manual trigger routes
app.use(
  '*',
  bearerAuth({
    verifyToken: (token, c) => token === c.env.INGEST_TOKEN,
  }),
);

/**
 * POST /ingest - Receives base64-encoded raw email content from Google Apps Script
 */
app.post('/ingest', async c => {
  // Validation: Check for body content
  const body = await c.req.text();
  if (!body || body.length === 0) {
    return c.json({error: 'Empty request body'}, 400);
  }

  // Process asynchronously and return 202 immediately
  c.executionCtx.waitUntil(processRawEmail(body, c.env));

  return c.json({message: 'Accepted'}, 202);
});

/**
 * POST /process - Manually triggers pending Lunch Money action processing
 */
app.post('/process', c => {
  c.executionCtx.waitUntil(processActions(c.env));

  return c.json({message: 'Accepted'}, 202);
});

// Export the Hono fetch handler combined with scheduled handler
const handlers: ExportedHandler<Env> = {
  fetch: app.fetch,
  scheduled: (_controller, env, ctx) => {
    ctx.waitUntil(processActions(env));
    ctx.waitUntil(checkOldActionEntries(env));
    ctx.waitUntil(cleanupNotifiedActions(env));
  },
};

const worker: ExportedHandler<Env> = withSentry(
  env => ({
    dsn: env.SENTRY_DSN,
    release: env.CF_VERSION_METADATA.id,
    tracesSampleRate: 1.0,
    sendDefaultPii: true,
    integrations: [consoleLoggingIntegration({levels: ['log', 'warn', 'error']})],
    enableLogs: true,
  }),
  handlers,
);

export default worker;
