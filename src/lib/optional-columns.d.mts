type QueryError = { code?: string | null; message?: string | null } | null | undefined;
export function isColumnMissing(error: QueryError, column: string): boolean;
export function selectWithOptionalColumn<R extends { error: QueryError }>(
  query: (columns: string) => PromiseLike<R>, column: string, columns: string,
): Promise<R>;
