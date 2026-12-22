import test from "node:test";
import assert from "node:assert/strict";
import {
  isValidStatsDate, shiftStatsDate, summarizeDailyOrders, taipeiDayRange,
} from "../../src/lib/daily-stats.mjs";

const item = (product_id, product_name, quantity, line_total) => ({ product_id, product_name, quantity, line_total });
const order = (status, payment_status, total, order_items = []) => ({ status, payment_status, total, order_items });

test("only real dates in YYYY-MM-DD form are accepted", () => {
  assert.equal(isValidStatsDate("2026-12-22"), true);
  assert.equal(isValidStatsDate("2028-02-29"), true);
  for (const bad of ["2026-02-29", "2026-13-01", "2026-1-1", "0026-12-22", "2026-12-22T00:00", "", null, undefined]) {
    assert.equal(isValidStatsDate(bad), false, String(bad));
  }
});

test("a Taipei day runs from midnight to midnight, UTC+8", () => {
  assert.deepEqual(taipeiDayRange("2026-12-22"), {
    startIso: "2026-12-21T16:00:00.000Z", endIso: "2026-12-22T16:00:00.000Z",
  });
  assert.equal(taipeiDayRange("2026-02-30"), null);
});

test("shifting days crosses months and years", () => {
  assert.equal(shiftStatsDate("2027-01-01", -1), "2026-12-31");
  assert.equal(shiftStatsDate("2028-02-28", 1), "2028-02-29");
});

test("sales count accepted orders whether or not they are paid", () => {
  const summary = summarizeDailyOrders([
    order("accepted", "unpaid", 100), order("preparing", "paid", 200),
    order("ready", "unpaid", 300), order("completed", "paid", 400),
  ]);
  assert.equal(summary.orderCount, 4);
  assert.equal(summary.revenue, 1000);
  assert.equal(summary.paidAmount, 600);
  assert.equal(summary.unpaidAmount, 400);
  assert.equal(summary.unpaidCount, 2);
});

test("pending and cancelled orders are listed but never added to sales or dishes", () => {
  const summary = summarizeDailyOrders([
    order("pending", "unpaid", 150, [item("a", "麻醬麵", 3, 150)]),
    order("cancelled", "unpaid", 80, [item("a", "麻醬麵", 1, 80)]),
    order("cancelled", "paid", 90, [item("a", "麻醬麵", 1, 90)]),
  ]);
  assert.equal(summary.orderCount, 0);
  assert.equal(summary.revenue, 0);
  assert.equal(summary.paidAmount, 0);
  assert.deepEqual([summary.pendingCount, summary.pendingAmount], [1, 150]);
  assert.deepEqual([summary.cancelledCount, summary.cancelledPaidCount, summary.cancelledPaidAmount], [2, 1, 90]);
  assert.deepEqual(summary.dishes, []);
});

test("dishes are ranked by portions, then amount", () => {
  const summary = summarizeDailyOrders([
    order("completed", "paid", 0, [item("a", "白飯", 2, 20), item("b", "海鮮湯麵", 2, 260)]),
    order("accepted", "unpaid", 0, [item("c", "燙青菜", 3, 120), item("b", "海鮮湯麵", 1, 130)]),
  ]);
  assert.deepEqual(summary.dishes.map(dish => [dish.name, dish.quantity, dish.amount]), [
    ["海鮮湯麵", 3, 390], ["燙青菜", 3, 120], ["白飯", 2, 20],
  ]);
});

test("a renamed dish stays one row under its latest name; deleted dishes group by name", () => {
  const summary = summarizeDailyOrders([
    order("completed", "paid", 0, [item("a", "舊名", 1, 50), item(null, "停賣的菜", 1, 30)]),
    order("completed", "paid", 0, [item("a", "新名", 1, 50), item(null, "停賣的菜", 1, 30)]),
  ]);
  assert.deepEqual(summary.dishes.map(dish => [dish.name, dish.quantity, dish.amount]), [["新名", 2, 100], ["停賣的菜", 2, 60]]);
});

test("a dish deleted and re-created under the same name is one row; two live namesakes stay apart", () => {
  const recreated = summarizeDailyOrders([
    order("completed", "paid", 0, [item(null, "白飯", 2, 20)]), order("completed", "paid", 0, [item("new", "白飯", 1, 10)]),
  ]);
  assert.deepEqual(recreated.dishes.map(dish => [dish.name, dish.quantity, dish.amount]), [["白飯", 3, 30]]);
  const namesakes = summarizeDailyOrders([
    order("completed", "paid", 0, [item(null, "招牌", 1, 10), item("a", "招牌", 2, 20), item("b", "招牌", 3, 30)]),
  ]);
  assert.deepEqual(namesakes.dishes.map(dish => dish.quantity), [3, 2, 1]);
});

test("a pending order already marked paid is reported, not counted as collected", () => {
  const summary = summarizeDailyOrders([order("pending", "paid", 70), order("pending", "unpaid", 30)]);
  assert.deepEqual([summary.pendingCount, summary.pendingPaidCount, summary.pendingPaidAmount, summary.paidAmount], [2, 1, 70, 0]);
});

test("no orders gives zeros, not blanks", () => {
  const summary = summarizeDailyOrders([]);
  assert.equal(summary.orderCount, 0);
  assert.equal(summary.revenue, 0);
  assert.deepEqual(summary.dishes, []);
});

test("orders keyed in by the store are part of the totals and also counted apart", () => {
  const order = (source, status, total) => ({ source, status, payment_status: "paid", total, order_items: [] });
  const summary = summarizeDailyOrders([
    order("online", "completed", 100), order("phone", "accepted", 200), order("walk_in", "completed", 50),
    order("walk_in", "cancelled", 999), { ...order("", "completed", 10), source: undefined },
  ]);
  assert.deepEqual([summary.orderCount, summary.revenue, summary.storeOrderCount, summary.storeOrderAmount], [4, 360, 2, 250]);
});
