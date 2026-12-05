import {subDays} from 'date-fns';
import {escapeMarkdown as e} from 'telegram-escape';

import {sendTelegramMessage} from './telegram';
import type {LunchMoneyAction, LunchMoneyActionRow} from './types';

const OLD_ACTION_THRESHOLD_DAYS = 15;

// Telegram rejects a message longer than this many characters
const TELEGRAM_MAX_LENGTH = 4096;

function formatOldAction(actionRow: LunchMoneyActionRow) {
  const action = JSON.parse(actionRow.action) as LunchMoneyAction;
  const date = new Date(actionRow.date_created).toLocaleDateString();
  const payee = action.match.expectedPayee;
  const dollars = action.match.expectedTotal / 100;
  const amount = dollars.toFixed(2);

  const actionLabel = action.type === 'split' ? 'Split' : 'Update';

  return [
    `*${e(actionRow.source)}* ${e(`(${date})`)}`,
    `${actionLabel}: ${e(payee)} \\- ${e(`$${amount}`)}`,
    action.type === 'update'
      ? `Note: ${e(action.note)}`
      : `Splits: ${action.split.length} items`,
    '',
  ];
}

/**
 * Generate notification message for old action entries
 */
export function formatOldActionsMessage(oldActions: LunchMoneyActionRow[]): string {
  const lines = [`💸 *${e('Unprocessed email-to-lunchmoney actions')}*`, ''];
  const footer = e("These entries need manual attention as they haven't been processed.");

  lines.push(
    `Found ${oldActions.length} action entries older than ${OLD_ACTION_THRESHOLD_DAYS} days:`,
  );
  lines.push('');

  // List the entries that fit in one Telegram message, leaving room to count
  // the rest
  for (const [index, actionRow] of oldActions.entries()) {
    const entry = formatOldAction(actionRow);
    const rest = oldActions.length - index - 1;
    const count = rest > 0 ? [e(`…and ${rest} more`), ''] : [];

    if ([...lines, ...entry, ...count, footer].join('\n').length > TELEGRAM_MAX_LENGTH) {
      lines.push(e(`…and ${rest + 1} more`), '');
      break;
    }

    lines.push(...entry);
  }

  lines.push(footer);

  return lines.join('\n');
}

/**
 * Check for action entries older than 2 weeks and notify via Telegram
 */
export async function checkOldActionEntries(env: Env): Promise<void> {
  const thresholdAgo = subDays(new Date(), OLD_ACTION_THRESHOLD_DAYS);
  const thresholdAgoISO = thresholdAgo.toISOString();

  const stmt = env.DB.prepare(`
    SELECT * FROM lunchmoney_actions
    WHERE date_created <= ?
      AND (old_entry_notified IS NULL OR old_entry_notified = FALSE)
    ORDER BY date_created ASC
  `);

  const result = await stmt.bind(thresholdAgoISO).all<LunchMoneyActionRow>();
  const oldActions = result.results;

  if (oldActions.length === 0) {
    return;
  }

  console.log(`Found ${oldActions.length} old action entries`);

  const message = formatOldActionsMessage(oldActions);
  await sendTelegramMessage(env, message);

  // Mark all these actions as notified
  const actionIds = oldActions.map(action => action.id);
  if (actionIds.length > 0) {
    // One JSON parameter for all ids: D1 binds at most 100 parameters per query
    await env.DB.prepare(
      `
      UPDATE lunchmoney_actions
      SET old_entry_notified = TRUE
      WHERE id IN (SELECT value FROM json_each(?))
    `,
    )
      .bind(JSON.stringify(actionIds))
      .run();
    console.log(`Marked ${actionIds.length} actions as notified`);
  }
}
