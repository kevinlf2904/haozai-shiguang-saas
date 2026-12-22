type QueryError = { code?: string | null; message?: string | null } | null | undefined;
export const MAX_ITEM_NOTE: number;
export function cleanItemNote(value: unknown, max?: number): string | null;
export function selectWithItemNotes<R extends { error: QueryError }>(
  query: (columns: string) => PromiseLike<R>, columns: string,
): Promise<R>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function canStoreItemNotes(supabase: any): Promise<boolean | null>;
