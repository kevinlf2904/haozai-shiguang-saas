type QueryError = { code?: string | null; message?: string | null } | null | undefined;
export const MAX_ANNOUNCEMENT: number;
export function cleanAnnouncement(value: unknown): string | null;
/** Takes a store_settings row; the columns may be missing before their migration. */
export function currentAnnouncement(settings: object | null | undefined, now?: Date): string;
export function selectWithAnnouncement<R extends { error: QueryError }>(
  query: (columns: string) => PromiseLike<R>, columns: string,
): Promise<R>;
