// D1 rejects a query that binds more than this many parameters
const D1_MAX_BOUND_PARAMETERS = 100;

/**
 * Run a statement over a list of ids in batches small enough for D1. `sql`
 * builds the statement from one batch's placeholders, e.g. `?,?,?`.
 */
export async function runForIds(
  env: Env,
  ids: readonly number[],
  sql: (placeholders: string) => string,
) {
  const statements = [];

  for (let start = 0; start < ids.length; start += D1_MAX_BOUND_PARAMETERS) {
    const batch = ids.slice(start, start + D1_MAX_BOUND_PARAMETERS);
    const placeholders = batch.map(() => '?').join(',');

    statements.push(env.DB.prepare(sql(placeholders)).bind(...batch));
  }

  await env.DB.batch(statements);
}
