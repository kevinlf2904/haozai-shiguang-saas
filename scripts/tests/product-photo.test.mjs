import test from "node:test";
import assert from "node:assert/strict";
import { isColumnMissing, selectWithOptionalColumn } from "../../src/lib/optional-columns.mjs";
import { isJpeg, newPhotoPath, photoUrl } from "../../src/lib/product-photo.mjs";

test("only files that really are JPEG are accepted", () => {
  assert.equal(isJpeg(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 0xff, 0xd9)), true);
  assert.equal(isJpeg(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 0)), false); // cut off
  assert.equal(isJpeg(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0xff, 0xd9)), false);
  assert.equal(isJpeg(new TextEncoder().encode("<svg onload=alert(1)>")), false);
  assert.equal(isJpeg(new Uint8Array()), false);
});

test("every upload gets a new path in the dish's own folder", () => {
  const path = newPhotoPath("AAAAAAAA-0000-4000-8000-000000000001", "bbbbbbbb-0000-4000-8000-000000000002");
  assert.match(path, /^aaaaaaaa-0000-4000-8000-000000000001\/bbbbbbbb-0000-4000-8000-000000000002\/[0-9a-f-]{36}\.jpg$/);
  assert.notEqual(path, newPhotoPath("AAAAAAAA-0000-4000-8000-000000000001", "bbbbbbbb-0000-4000-8000-000000000002"));
  assert.equal(photoUrl("https://x.example/", "a/b.jpg"), "https://x.example/storage/v1/object/public/product-photos/a/b.jpg");
  assert.equal(photoUrl("https://x.example", null), null);
  assert.equal(photoUrl(undefined, "a/b.jpg"), null);
});

test("a column that is not there yet is left out; other errors are reported", async t => {
  t.mock.method(console, "warn", () => {});
  const missing = { code: "42703", message: "column products.photo_path does not exist" };
  const asked = [];
  const query = failure => async columns => {
    asked.push(columns);
    return columns.includes("photo_path") ? { data: null, error: failure } : { data: [1], error: null };
  };
  assert.deepEqual(await selectWithOptionalColumn(query(missing), "photo_path", "id"), { data: [1], error: null });
  assert.deepEqual(asked, ["id,photo_path", "id"]);
  const denied = { code: "42501", message: "permission denied" };
  assert.deepEqual(await selectWithOptionalColumn(query(denied), "photo_path", "id"), { data: null, error: denied });
  assert.equal(isColumnMissing({ code: "42703", message: "column orders.due_at does not exist" }, "source"), false);
  assert.equal(isColumnMissing(null, "source"), false);
});
