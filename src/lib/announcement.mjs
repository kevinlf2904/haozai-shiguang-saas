// 「店家公告」: one line of text the store shows above its menu, for today only or
// until it is removed. Shared by the storefront API and the store's settings.

import { cleanItemNote } from "./item-notes.mjs";
import { isColumnMissing } from "./optional-columns.mjs";
import { taipeiDateString } from "./store-hours.mjs";

/** The check on store_settings.announcement uses the same limit. */
export const MAX_ANNOUNCEMENT = 60;

/** One trimmed line of text, "" for none, or null when it cannot be used. */
export const cleanAnnouncement = value => cleanItemNote(value, MAX_ANNOUNCEMENT);

/** What customers see right now; "" once its last day (Taipei time) has passed. */
export function currentAnnouncement(settings, now = new Date()) {
  const until = settings?.announcement_until;
  return until && until < taipeiDateString(now) ? "" : settings?.announcement || "";
}

/** Reads store_settings with the announcement, or without it before the migration is applied. */
export async function selectWithAnnouncement(query, columns) {
  const result = await query(columns + ",announcement,announcement_until");
  return isColumnMissing(result.error, "announcement") ? query(columns) : result;
}
