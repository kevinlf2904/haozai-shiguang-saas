import test from "node:test";
import assert from "node:assert/strict";
import { canStoreItemNotes, cleanItemNote, MAX_ITEM_NOTE, selectWithItemNotes } from "../../src/lib/item-notes.mjs";

const missing = { code: "42703", message: "column order_items_1.note does not exist" };

test("a note becomes one trimmed line; anything the database would refuse is cleaned or rejected", () => {
  assert.equal(cleanItemNote("  不要蔥\n少油 \t"), "不要蔥 少油");
  for (const empty of [undefined, null, "", " \n "]) assert.equal(cleanItemNote(empty), "");
  assert.equal(cleanItemNote("辣\u0000一點\ud83c"), "辣 一點");
  assert.equal(cleanItemNote("🌶️少一點"), "🌶️少一點");
  assert.equal(cleanItemNote("字".repeat(MAX_ITEM_NOTE)), "字".repeat(MAX_ITEM_NOTE));
  assert.equal(cleanItemNote("字".repeat(MAX_ITEM_NOTE + 1)), null);
  for (const bad of [5, {}, ["x"], true]) assert.equal(cleanItemNote(bad), null);
});

test("orders are still read before the note column exists", async () => {
  const asked = [];
  const read = await selectWithItemNotes(async columns => {
    asked.push(columns);
    return columns.includes("order_items(note,") ? { data: null, error: missing } : { data: "ok", error: null };
  }, "id,order_items(id)");
  assert.equal(read.data, "ok");
  assert.deepEqual(asked, ["id,order_items(note,id)", "id,order_items(id)"]);
  const other = await selectWithItemNotes(async () => ({ error: { code: "57014", message: "timeout" } }), "order_items(id)");
  assert.equal(other.error.code, "57014");
});

test("whether notes can be stored: no, unknown, then yes without asking again", async () => {
  let asked = 0;
  const database = error => ({ from: () => ({ select: () => ({ limit: async () => { asked += 1; return { error }; } }) }) });
  assert.equal(await canStoreItemNotes(database(missing)), false);
  assert.equal(await canStoreItemNotes(database({ message: "fetch failed" })), null);
  assert.equal(await canStoreItemNotes(database(null)), true);
  assert.equal(await canStoreItemNotes(database(missing)), true);
  assert.equal(asked, 3);
});
