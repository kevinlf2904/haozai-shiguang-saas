import test from "node:test";
import assert from "node:assert/strict";
import { cleanAnnouncement, currentAnnouncement, MAX_ANNOUNCEMENT, selectWithAnnouncement } from "../../src/lib/announcement.mjs";

test("an announcement for today ends at midnight in Taipei; the other kind stays", () => {
  const today = { announcement: "今天滷味提早賣完", announcement_until: "2026-12-22" };
  assert.equal(currentAnnouncement(today, new Date("2026-12-22T15:59:00Z")), "今天滷味提早賣完");
  assert.equal(currentAnnouncement(today, new Date("2026-12-22T16:00:00Z")), "");
  assert.equal(currentAnnouncement({ announcement: "過年公休", announcement_until: null }, new Date("2027-12-22T16:00:00Z")), "過年公休");
  for (const nothing of [null, undefined, {}, { announcement: "", announcement_until: null }]) assert.equal(currentAnnouncement(nothing), "");
});

test("an announcement is one line of limited length", () => {
  assert.equal(cleanAnnouncement("  今天\n 提早打烊 "), "今天 提早打烊");
  assert.equal(cleanAnnouncement("   "), "");
  assert.equal(cleanAnnouncement("字".repeat(MAX_ANNOUNCEMENT)).length, MAX_ANNOUNCEMENT);
  assert.equal(cleanAnnouncement("字".repeat(MAX_ANNOUNCEMENT + 1)), null);
  assert.equal(cleanAnnouncement(5), null);
});

test("the menu still loads before the migration, but other errors are not hidden", async () => {
  const asked = [];
  const answer = error => async columns => {
    asked.push(columns);
    return columns.includes("announcement") ? { data: null, error } : { data: { prep_time_minutes: 20 }, error: null };
  };
  const missing = { code: "42703", message: "column store_settings.announcement does not exist" };
  assert.deepEqual((await selectWithAnnouncement(answer(missing), "prep_time_minutes")).data, { prep_time_minutes: 20 });
  assert.deepEqual(asked, ["prep_time_minutes,announcement,announcement_until", "prep_time_minutes"]);
  assert.equal((await selectWithAnnouncement(answer({ code: "57014", message: "timeout" }), "prep_time_minutes")).error.code, "57014");
});
