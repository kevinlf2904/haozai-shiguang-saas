import test from "node:test";
import assert from "node:assert/strict";
import {
  formatPickupTime, isPickupColumnUnavailable, isPickupTimeAllowed, isPickupTimestamp, pickupTimeOptions, selectWithPickupColumns, sortOrdersByDueTime,
} from "../../src/lib/pickup-time.mjs";

const laozhang = {
  is_accepting_orders: true, closed_dates: [], prep_time_minutes: 20, pickup_interval_minutes: 15,
  weekly_hours: Object.fromEntries(["mon", "tue", "wed", "thu", "fri", "sun"].map(day =>
    [day, [{ open: "11:30", close: "15:00" }, { open: "17:00", close: "19:30" }]])),
};
// 2026-12-21 is a Monday, 2026-12-26 a Saturday (Taipei).
const taipei = iso => new Date(iso + "+08:00");
const labels = (settings, at) => pickupTimeOptions(settings, taipei(at)).map(option => option.label);

test("lunch orders can pick the rest of lunch and the evening slot", () => {
  const result = labels(laozhang, "2026-12-21T14:00:00");
  assert.deepEqual(result, ["14:30", "14:45", "17:30", "17:45", "18:00", "18:15", "18:30", "18:45", "19:00", "19:15"]);
});

test("the first time respects preparation time and opening time", () => {
  assert.equal(labels(laozhang, "2026-12-21T11:30:00")[0], "12:00");
  assert.equal(labels(laozhang, "2026-12-21T11:40:00")[0], "12:00"); // exactly 20 minutes ahead
  assert.equal(labels(laozhang, "2026-12-21T11:40:01")[0], "12:15");
});

test("nothing is offered when the day is over, closed, or the feature is off", () => {
  assert.deepEqual(labels(laozhang, "2026-12-21T19:10:00"), []);
  assert.deepEqual(labels(laozhang, "2026-12-26T12:00:00"), []);
  assert.deepEqual(labels({ ...laozhang, closed_dates: ["2026-12-21"] }, "2026-12-21T12:00:00"), []);
  assert.deepEqual(labels({ ...laozhang, pickup_interval_minutes: null }, "2026-12-21T12:00:00"), []);
  // Before the migration the column is missing altogether.
  assert.deepEqual(labels({ ...laozhang, pickup_interval_minutes: undefined }, "2026-12-21T12:00:00"), []);
  assert.deepEqual(pickupTimeOptions(null), []);
});

test("a store without configured hours offers times until midnight", () => {
  const result = labels({ ...laozhang, weekly_hours: {} }, "2026-12-26T22:50:00");
  assert.deepEqual(result, ["23:15", "23:30", "23:45"]);
});

test("a chosen time survives the grace period, then expires", () => {
  const noon = "2026-12-21T12:00:00+08:00";
  assert.equal(isPickupTimeAllowed(laozhang, noon, taipei("2026-12-21T11:45:00")), true);
  assert.equal(isPickupTimeAllowed(laozhang, noon, taipei("2026-12-21T11:45:01")), false);
});

test("the grace period never opens the kitchen early or changes the day", () => {
  assert.equal(isPickupTimeAllowed(laozhang, "2026-12-21T17:15:00+08:00", taipei("2026-12-21T14:00:00")), false);
  assert.equal(isPickupTimeAllowed(laozhang, "2026-12-21T15:00:00+08:00", taipei("2026-12-21T14:00:00")), false);
  assert.equal(isPickupTimeAllowed(laozhang, "2026-12-22T12:00:00+08:00", taipei("2026-12-21T14:00:00")), false);
  assert.equal(isPickupTimeAllowed(laozhang, "2026-12-21T12:07:00+08:00", taipei("2026-12-21T11:30:00")), false);
});

test("only real moments in the offered format are accepted from the browser", () => {
  assert.equal(isPickupTimestamp("2026-12-21T17:30:00+08:00"), true);
  assert.equal(isPickupTimestamp("2028-02-29T00:00:00+08:00"), true);
  for (const value of ["2026-02-30T12:00:00+08:00", "2026-02-29T12:00:00+08:00", "2026-13-01T12:00:00+08:00",
    "2026-12-21T24:00:00+08:00", "2026-12-21T17:30:00Z", "2026-12-21T17:30:30+08:00", "17:30", "", null, 0]) {
    assert.equal(isPickupTimestamp(value), false, String(value));
  }
});

test("every offered time is one the server accepts", () => {
  for (const option of pickupTimeOptions({ ...laozhang, weekly_hours: {} }, taipei("2026-12-26T00:00:00"))) {
    assert.equal(isPickupTimestamp(option.value), true, option.value);
  }
});

test("pickup times are shown in Taipei time", () => {
  assert.equal(formatPickupTime("2026-12-21T09:30:00+00:00"), "17:30");
  assert.equal(formatPickupTime("2026-12-21T16:05:00Z"), "00:05");
  assert.equal(formatPickupTime(null), "");
  assert.equal(formatPickupTime("nonsense"), "");
});

test("kitchen order: waiting for acceptance, then earliest due, then ready, then finished", () => {
  const order = (order_number, status, created, due) => ({
    order_number, status, created_at: "2026-12-21T" + created + ":00+08:00",
    due_at: due ? "2026-12-21T" + due + ":00+08:00" : null,
  });
  const orders = [
    order(6, "completed", "11:35", "11:55"), order(5, "ready", "11:36", "11:56"),
    order(4, "pending", "12:10", "12:30"), order(3, "accepted", "11:40", "18:00"),
    order(2, "preparing", "12:00", null), order(1, "cancelled", "11:50", "12:10"),
  ];
  assert.deepEqual(sortOrdersByDueTime(orders).map(item => item.order_number), [4, 2, 3, 5, 1, 6]);
  assert.equal(orders[0].order_number, 6); // input is not reordered
});

test("missing columns are detected for the pre-migration fallback", () => {
  assert.equal(isPickupColumnUnavailable({ code: "42703", message: "column orders.due_at does not exist" }), true);
  assert.equal(isPickupColumnUnavailable({ code: "PGRST116", message: "no rows" }), false);
  assert.equal(isPickupColumnUnavailable(null), false);
});

test("reads retry without the new columns only when those are missing", async () => {
  const run = async error => {
    const asked = [];
    const result = await selectWithPickupColumns(async columns => {
      asked.push(columns);
      return asked.length === 1 ? { data: null, error } : { data: ["old row"], error: null };
    }, "requested_pickup_at,due_at", "id,status");
    return { asked, result };
  };
  const missing = await run({ code: "42703", message: "column orders.requested_pickup_at does not exist" });
  assert.deepEqual(missing.asked, ["requested_pickup_at,due_at,id,status", "id,status"]);
  assert.deepEqual(missing.result.data, ["old row"]);
  const denied = await run({ code: "42501", message: "permission denied for table orders" });
  assert.equal(denied.asked.length, 1);
  assert.equal(denied.result.error.code, "42501");
  assert.equal((await run(null)).asked.length, 1);
});
