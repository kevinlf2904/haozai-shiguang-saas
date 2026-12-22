// Netlify deploys main as soon as a PR merges, which can be before its migrations
// are applied. Readers list the columns they would like, newest first, and fall
// back to the older list so menus and orders keep working in between.

/** True when a query failed because `column` does not exist yet. */
export function isColumnMissing(error, column) {
  if (!error) return false;
  return (error.code === "42703" || error.code === "PGRST204") && (error.message || "").includes(column);
}

/** Runs `query` with `column` added to `columns`, and again without it when it does not exist yet. */
export async function selectWithOptionalColumn(query, column, columns) {
  const result = await query(columns + "," + column);
  if (!isColumnMissing(result.error, column)) return result;
  console.warn("optional_column_unavailable", JSON.stringify({ column }));
  return query(columns);
}
