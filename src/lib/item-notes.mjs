// 「單品備註」: the note of one dish in an order, next to the note for the whole
// order. Shared by the customer menu, the store's 加單 page and the order APIs.

import { isColumnMissing } from "./optional-columns.mjs";

/** The check on order_items.note and both order functions use the same limit. */
export const MAX_ITEM_NOTE = 100;

/** One trimmed line of text, "" when nothing was written, or null when it is not a usable note. */
export function cleanItemNote(value, max = MAX_ITEM_NOTE) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") return null;
  // Control characters and broken emoji would be refused by the database.
  const note = value.replace(/[\p{Cc}\p{Cs}\s]+/gu, " ").trim();
  return note.length <= max ? note : null;
}

/** Reads order_items with their note, or without it before the migration is applied. */
export async function selectWithItemNotes(query, columns) {
  const result = await query(columns.replace("order_items(", "order_items(note,"));
  return isColumnMissing(result.error, "note") ? query(columns) : result;
}

let itemNotesReady = false;

/**
 * Whether the database can store item notes yet. Before its migration, the order
 * functions would accept a note and silently lose it, so nobody may write one.
 * Returns null when the database could not be asked. Needs a service-role client.
 */
export async function canStoreItemNotes(supabase) {
  if (itemNotesReady) return true;
  const { error } = await supabase.from("order_items").select("note").limit(0);
  if (!error) itemNotesReady = true;
  return error ? (isColumnMissing(error, "note") ? false : null) : true;
}
