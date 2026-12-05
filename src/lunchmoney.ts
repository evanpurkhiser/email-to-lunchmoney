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

function isMatch(match: LunchMoneyMatch, txn: any) {
  return (
    [match.expectedPayee, ...(match.alternatePayees ?? [])].includes(txn.payee) &&
    txn.amount === (match.expectedTotal / 100).toFixed(4)
  );
}

// The category of the transaction a match finds near a date, reviewed or
// not, or undefined until that transaction imports
async function categoryNear(env: Env, match: LunchMoneyMatch, date: string) {
  const near = new Date(date);

  const params = new URLSearchParams({
    start_date: format(subDays(near, CATEGORY_LOOKUP_DAYS), 'yyyy-MM-dd'),
    end_date: format(addDays(near, CATEGORY_LOOKUP_DAYS), 'yyyy-MM-dd'),
    pending: 'true',
  });

  const txnsResp = await lunchMoneyApi(env, `/transactions?${params}`);
  const source = txnsResp.transactions.find((txn: any) => isMatch(match, txn));

  return source?.category_id as number | null | undefined;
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

  const now = new Date();
  const twoWeeksAgo = subDays(now, LOOKBACK_DAYS);

  const params = new URLSearchParams({
    start_date: format(twoWeeksAgo, 'yyyy-MM-dd'),
    end_date: format(now, 'yyyy-MM-dd'),
    status: 'uncleared',
    pending: 'true',
  });

  const txnsResp = await lunchMoneyApi(env, `/transactions?${params}`);

  console.log(`Got ${txnsResp.transactions.length} Lunch Money Transactions`);

  // iterate through all actions and then use transactions.find to locate a
  // transaction that has a matching payee name to what's expected in the
  // action as well as matching amount
  const processedActionIds: number[] = [];

  // track which transactions we've already assigned
  const assignedTransactions: number[] = [];

  for (const actionRow of actions) {
    const action: LunchMoneyAction = JSON.parse(actionRow.action);

    // Find matching transaction by payee name. Look for newest transactions
    // first, since we're processing actions in order of newest to oldest
    const matchingTransaction = txnsResp.transactions
      .reverse()
      .find(
        (txn: any) =>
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

    // In a try catch try to process the lunch money action with the found
    // transaction. Either `update` which will just set the note, or `split`
    // which spits the transaction and sets the note from each split
    try {
      if (action.type === 'update') {
        const categoryId =
          action.categoryFrom === undefined
            ? undefined
            : await categoryNear(env, action.categoryFrom, matchingTransaction.date);

        if (action.categoryFrom !== undefined && categoryId === undefined) {
          console.log(
            `No transaction to copy a category from for action ${actionRow.id}`,
          );
          continue;
        }

        const transaction = {
          id: matchingTransaction.id,
          notes: action.note,
          ...(action.payee === undefined ? {} : {payee: action.payee}),
          ...(typeof categoryId === 'number' ? {category_id: categoryId} : {}),
          status: action.markReviewed ? 'cleared' : 'uncleared',
        };

        await lunchMoneyApi(env, `/transactions/${matchingTransaction.id}`, {
          method: 'PUT',
          body: JSON.stringify({transaction}),
        });
      }

      if (action.type === 'split') {
        // Convert split data from our format to API format
        const split = action.split.map(item => ({
          amount: (item.amount / 100).toFixed(2),
          notes: item.note,
          category_id: matchingTransaction.category_id,
          status: item.markReviewed ? 'cleared' : 'uncleared',
        }));

        await lunchMoneyApi(env, `/transactions/${matchingTransaction.id}`, {
          method: 'PUT',
          body: JSON.stringify({split}),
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

  // Bulk remove processed actions
  if (processedActionIds.length > 0) {
    const placeholders = processedActionIds.map(() => '?').join(',');
    await env.DB.prepare(`DELETE FROM lunchmoney_actions WHERE id IN (${placeholders})`)
      .bind(...processedActionIds)
      .run();
    console.log(`Removed ${processedActionIds.length} processed actions from database`);
  }
}
