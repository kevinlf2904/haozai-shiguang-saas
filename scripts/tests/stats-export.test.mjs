import test from "node:test";
import assert from "node:assert/strict";
import { summarizeDailyOrders } from "../../src/lib/daily-stats.mjs";
import {
  buildStatsCsv, csvCell, datesRange, exportFileName, isValidStatsMonth, monthDates,
} from "../../src/lib/stats-export.mjs";

const line = (product_id, product_name, quantity, line_total) => ({ product_id, product_name, quantity, line_total });
const order = (order_number, created_at, status, payment_status, total, more = {}) => ({
  id: "o" + order_number, order_number, created_at, status, payment_status, total, fulfillment: "takeaway", source: "online", order_items: [], ...more,
});
const orders = [
  // 00:30 on 1 December in Taipei, still November in UTC.
  order(1, "2026-11-30T16:30:00Z", "completed", "paid", 260, { order_items: [line("a", "海鮮湯麵", 2, 260)] }),
  order(2, "2026-12-01T04:00:00Z", "accepted", "unpaid", 120, { fulfillment: "dine_in", source: "phone", order_items: [line("b", "=1+1 特餐", 1, 120)] }),
  order(3, "2026-12-01T05:00:00Z", "pending", "unpaid", 90),
  order(4, "2026-12-03T05:00:00Z", "cancelled", "paid", 80),
  order(5, "2026-12-03T06:00:00Z", "ready", "paid", 130, { order_items: [line("a", "海鮮湯麵", 1, 130)] }),
];
const dates = monthDates("2026-12", "2026-12-03");
const rows = kind => buildStatsCsv(kind, orders, dates).replace("\uFEFF", "").trimEnd().split("\r\n").map(row => row.split(","));

test("only real months, whole or up to today, in Taiwan time", () => {
  for (const [month, ok] of [["2026-12", true], ["2026-13", false], ["2026-1", false], ["1999-12", false], [null, false]]) assert.equal(isValidStatsMonth(month), ok);
  assert.deepEqual(dates, ["2026-12-01", "2026-12-02", "2026-12-03"]);
  assert.equal(monthDates("2028-02", "2030-01-01").length, 29);
  assert.deepEqual(monthDates("2027-01", "2026-12-31"), []);
  assert.deepEqual(datesRange(monthDates("2026-11", "2026-12-03")), { startIso: "2026-10-31T16:00:00.000Z", endIso: "2026-11-30T16:00:00.000Z" });
});

test("text can never run as a formula; numbers stay numbers", () => {
  for (const text of ["=1+1", "+886", "-1", "@SUM(A1)", "  =1", "\t=1", "\u0000=1", "＝1+1", "＠x"]) assert.equal(csvCell(text), "'" + text);
  assert.equal(csvCell("\rx"), "\"'\rx\"");
  assert.equal(csvCell('=HYPERLINK("x","y")'), '"\'=HYPERLINK(""x"",""y"")"');
  assert.deepEqual([csvCell(-5), csvCell(0), csvCell("牛肉麵（大）"), csvCell("2026-12-01"), csvCell(null)], ["-5", "0", "牛肉麵（大）", "2026-12-01", ""]);
  assert.equal(csvCell('大碗,"加麵"'), '"大碗,""加麵"""');
});

test("Excel can tell it is Chinese", () => {
  assert.equal(Buffer.from(buildStatsCsv("daily", [], dates)).subarray(0, 3).toString("hex"), "efbbbf");
});

test("each day equals what the page shows for that day, and the last row is the month", () => {
  const [header, first, second, third, total] = rows("daily");
  assert.equal(header.length, first.length);
  assert.deepEqual(first, ["2026-12-01", "二", "2", "380", "260", "120", "1", "1", "260", "1", "120", "1", "90", "0", "0"]);
  assert.deepEqual(second.slice(0, 4), ["2026-12-02", "三", "0", "0"]);
  assert.deepEqual(third.slice(2), ["1", "130", "130", "0", "0", "1", "130", "0", "0", "0", "0", "1", "80"]);
  const month = summarizeDailyOrders(orders);
  assert.deepEqual(total.slice(0, 6), ["合計", "", String(month.orderCount), String(month.revenue), String(month.paidAmount), String(month.unpaidAmount)]);
  for (let column = 2; column < header.length; column += 1) {
    assert.equal(Number(total[column]), [first, second, third].reduce((sum, row) => sum + Number(row[column]), 0), header[column]);
  }
});

test("dishes and orders add up to the same sales", () => {
  assert.deepEqual(rows("dishes").slice(1), [["1", "海鮮湯麵", "3", "390"], ["2", "'=1+1 特餐", "1", "120"], ["合計", "", "4", "510"]]);
  const list = rows("orders");
  assert.deepEqual(list[1], ["1", "2026-12-01 00:30", "線上點餐", "外帶", "已完成", "已付款", "海鮮湯麵 ×2", "260", "260"]);
  assert.deepEqual(list[2].slice(2), ["店內加單（電話）", "內用", "已接單", "未付款", "'=1+1 特餐 ×1", "120", "120"]);
  assert.deepEqual(list.slice(3, 5).map(row => row.at(-1)), ["0", "0"]);
  assert.equal(list.at(-1).at(-1), "510");
});

test("the file name says store, content and month, and is safe on any computer", () => {
  assert.equal(exportFileName("老張/麵店", "daily", "2026-11", monthDates("2026-11", "2026-12-03")), "老張 麵店_每日營業額_2026-11.csv");
  assert.equal(exportFileName("老張麵店", "orders", "2026-12", dates), "老張麵店_每筆訂單_2026-12（到3日）.csv");
});
