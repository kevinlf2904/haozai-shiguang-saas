import test from "node:test";
import assert from "node:assert/strict";
import {
  isSoldOutColumnUnavailable, isSoldOutToday, isStoreOpenAt, isWithinBusinessHours, taipeiDateString, taipeiParts,
} from "../../src/lib/store-hours.mjs";

const laozhang = {
  is_accepting_orders: true,
  closed_dates: [],
  weekly_hours: Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sun"].map(day =>
    [day, [{ open: "11:30", close: "15:00" }, { open: "17:00", close: "19:30" }]])),
};
// 2026-12-21 is a Monday, 2026-12-26 a Saturday (Taipei).
const taipei = (iso) => new Date(iso + "+08:00");

test("Taipei parts ignore the server's own time zone", () => {
  assert.deepEqual(taipeiParts(new Date("2026-12-21T16:30:00Z")), { date: "2026-12-22", day: "tue", time: "00:30" });
  assert.equal(taipeiDateString(new Date("2026-12-21T15:59:00Z")), "2026-12-21");
});

test("orders are open inside a slot and closed between and after slots", () => {
  assert.equal(isStoreOpenAt(laozhang, taipei("2026-12-21T11:30:00")), true);
  assert.equal(isStoreOpenAt(laozhang, taipei("2026-12-21T14:59:00")), true);
  assert.equal(isStoreOpenAt(laozhang, taipei("2026-12-21T15:00:00")), false);
  assert.equal(isStoreOpenAt(laozhang, taipei("2026-12-21T16:00:00")), false);
  assert.equal(isStoreOpenAt(laozhang, taipei("2026-12-21T19:30:00")), false);
});

test("Saturday has no slots, so the store is closed all day", () => {
  assert.equal(isWithinBusinessHours(laozhang, taipei("2026-12-26T12:00:00")), false);
});

test("closed dates and the manual pause both stop ordering", () => {
  assert.equal(isStoreOpenAt({ ...laozhang, closed_dates: ["2026-12-21"] }, taipei("2026-12-21T12:00:00")), false);
  const paused = { ...laozhang, is_accepting_orders: false };
  assert.equal(isWithinBusinessHours(paused, taipei("2026-12-21T12:00:00")), true);
  assert.equal(isStoreOpenAt(paused, taipei("2026-12-21T12:00:00")), false);
});

test("a store with no hours configured is not limited by schedule", () => {
  assert.equal(isStoreOpenAt({ is_accepting_orders: true, weekly_hours: {}, closed_dates: [] }, taipei("2026-12-26T03:00:00")), true);
});

test("sold out only counts for today's Taipei date", () => {
  const lateNight = new Date("2026-12-21T15:30:00Z"); // 23:30 Taipei on 12-21
  assert.equal(isSoldOutToday("2026-12-21", lateNight), true);
  assert.equal(isSoldOutToday("2026-12-21", new Date("2026-12-21T16:00:00Z")), false); // midnight Taipei
  assert.equal(isSoldOutToday(null, lateNight), false);
});

test("a missing sold_out_on column is detected for the pre-migration fallback", () => {
  assert.equal(isSoldOutColumnUnavailable({ code: "42703", message: "column products.sold_out_on does not exist" }), true);
  assert.equal(isSoldOutColumnUnavailable({ code: "PGRST116", message: "no rows" }), false);
  assert.equal(isSoldOutColumnUnavailable(null), false);
});
