import {addDays, format, subDays} from 'date-fns';

import type {LunchMoneyAction, LunchMoneyActionRow, LunchMoneyMatch} from './types';

const LOOKBACK_DAYS = 180;

// Days either side of a transaction to look for the one it copies a
// category from, such as an Uber Eats tip's order
const CATEGORY_LOOKUP_DAYS = 14;

async function lunchMoneyApi(env: Env, endpoint: string, options: RequestInit = {}) {
  const url = `https://dev.lunchmoney.app/v1${endpoint}`;

  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${env.LUNCHMONEY_API_KEY}`,
      'Content-Type': 'application/json',
      ...options.headers,
    },
  });

  if (!response.ok) {
    throw new Error(`LunchMoney API error: ${response.status} ${response.statusText}`);
  }

  return response.json() as Record<string, any>;
}

function hasNote(note: string | null) {
  return note !== null && note !== '';
}

interface PendingTransaction {
  id: number;
  date: string;
  notes: string | null;
  payee: string;
  amount: string;
  category_id?: number | null;
}

function isMatch(match: LunchMoneyMatch, transaction: PendingTransaction) {
  const expectedDollars = match.expectedTotal / 100;

  return (
    [match.expectedPayee, ...(match.alternatePayees ?? [])].includes(transaction.payee) &&
    transaction.amount === expectedDollars.toFixed(4)
  );
}

// The category an update copies from another transaction near its date,
// reviewed or not: undefined when it copies none, null until that
// transaction imports
async function copiedCategory(
  env: Env,
  action: LunchMoneyAction,
  transaction: PendingTransaction,
) {
  if (action.type !== 'update' || action.categoryFrom === undefined) {
    return;
  }

  const source = action.categoryFrom;
  const near = new Date(transaction.date);

  const params = new URLSearchParams({
    start_date: format(subDays(near, CATEGORY_LOOKUP_DAYS), 'yyyy-MM-dd'),
    end_date: format(addDays(near, CATEGORY_LOOKUP_DAYS), 'yyyy-MM-dd'),
    pending: 'true',
  });

  const response = await lunchMoneyApi(env, `/transactions?${params}`);
  const nearby: PendingTransaction[] = response.transactions;
  const found = nearby.find(txn => isMatch(source, txn));

  return found === undefined ? null : (found.category_id ?? undefined);
}

function actionPayload(
  action: LunchMoneyAction,
  transaction: PendingTransaction,
  categoryId?: number,
) {
  if (action.type === 'update') {
    return {
      transaction: {
        id: transaction.id,
        notes: action.note,
        ...(action.payee === undefined ? {} : {payee: action.payee}),
        ...(categoryId === undefined ? {} : {category_id: categoryId}),
        status: action.markReviewed ? 'cleared' : 'uncleared',
      },
    };
  }

  if (action.type === 'split') {
    return {
      split: action.split.map(item => {
        const dollars = item.amount / 100;

        return {
          amount: dollars.toFixed(2),
          notes: item.note,
          category_id: transaction.category_id,
          status: item.markReviewed ? 'cleared' : 'uncleared',
        };
      }),
    };
  }
}

async function listPendingTransactions(env: Env) {
  const now = new Date();
  const twoWeeksAgo = subDays(now, LOOKBACK_DAYS);

  const params = new URLSearchParams({
    start_date: format(twoWeeksAgo, 'yyyy-MM-dd'),
    end_date: format(now, 'yyyy-MM-dd'),
    status: 'uncleared',
    pending: 'true',
  });

  const response = await lunchMoneyApi(env, `/transactions?${params}`);
  const transactions: PendingTransaction[] = response.transactions;

  console.log(`Got ${transactions.length} Lunch Money Transactions`);

  return transactions;
}

async function applyActions(env: Env, actions: readonly LunchMoneyActionRow[]) {
  const transactions = await listPendingTransactions(env);
  const processedActionIds: number[] = [];

  // track which transactions we've already assigned
  const assignedTransactions: number[] = [];

  for (const actionRow of actions) {
    const action: LunchMoneyAction = JSON.parse(actionRow.action);

    // Find matching transaction by payee name. Look for newest transactions
    // first, since we're processing actions in order of newest to oldest
    const matchingTransaction = transactions
      .reverse()
      .find(
        txn =>
          !assignedTransactions.includes(txn.id) &&
          !hasNote(txn.notes) &&
          isMatch(action.match, txn),
      );

    // if we can't find the transaction skip it
    if (matchingTransaction === undefined) {
      console.log(`No matching transaction found for action ${actionRow.id}`);
      continue;
    }

    console.log(`Found matching transaction for action ${actionRow.id}`, {
      matchingTransaction,
      actionRow,
    });

    try {
      const categoryId = await copiedCategory(env, action, matchingTransaction);

      if (categoryId === null) {
        console.log(`No transaction to copy a category from for action ${actionRow.id}`);
        continue;
      }

      const payload = actionPayload(action, matchingTransaction, categoryId);
      if (payload) {
        await lunchMoneyApi(env, `/transactions/${matchingTransaction.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
      }

      assignedTransactions.push(matchingTransaction.id);

      // Record which lm action IDs have been processed so we can bulk remove them
      // from the database at the end
      processedActionIds.push(actionRow.id);
      console.log(`Successfully processed action ${actionRow.id}`);
    } catch (error) {
      console.error(`Failed to process action ${actionRow.id}:`, error);
    }
  }

  return processedActionIds;
}

export async function processActions(env: Env) {
  const stmt = env.DB.prepare(
    'SELECT * FROM lunchmoney_actions ORDER BY date_created ASC',
  );
  const actionsResult = await stmt.all<LunchMoneyActionRow>();
  const actions = actionsResult.results;

  // bail if there's no pending actions to process
  if (actions.length === 0) {
    console.log('No pending actions to process');
    return;
  }

  console.log(`Got ${actions.length} pending actions`);

  const processedActionIds = await applyActions(env, actions);

  // Bulk remove processed actions
  if (processedActionIds.length > 0) {
    const placeholders = processedActionIds.map(() => '?').join(',');
    await env.DB.prepare(`DELETE FROM lunchmoney_actions WHERE id IN (${placeholders})`)
      .bind(...processedActionIds)
      .run();
    console.log(`Removed ${processedActionIds.length} processed actions from database`);
  }
}
