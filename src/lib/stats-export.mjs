// 「營業統計下載」: one month as a CSV file for Excel. The sums come from
// summarizeDailyOrders, the same function the page uses, so they always agree.
// Nothing a customer typed (name, phone, table, notes) is in the files.

import { COUNTED_ORDER_STATUSES, shiftStatsDate, summarizeDailyOrders, taipeiDayRange } from "./daily-stats.mjs";
import { taipeiDateString, taipeiParts } from "./store-hours.mjs";

export const EXPORT_KINDS = Object.freeze({ daily: "每日營業額", dishes: "菜色銷量", orders: "每筆訂單" });

const STATUS_LABELS = { pending: "待接單", accepted: "已接單", preparing: "製作中", ready: "可取餐", completed: "已完成", cancelled: "已取消" };
const SOURCE_LABELS = { online: "線上點餐", phone: "店內加單（電話）", walk_in: "店內加單（現場）" };
const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];

/** True for YYYY-MM (years 2000–2099). */
export function isValidStatsMonth(value) {
  return typeof value === "string" && /^20\d{2}-(0[1-9]|1[0-2])$/.test(value);
}

/** Every date of the month, or up to today while the month is not over. */
export function monthDates(month, today) {
  const dates = [];
  for (let date = month + "-01"; date.startsWith(month) && date <= today; date = shiftStatsDate(date, 1)) dates.push(date);
  return dates;
}

/** UTC instants from the first of these dates to the end of the last, in Taiwan time. */
export function datesRange(dates) {
  return { startIso: taipeiDayRange(dates[0]).startIso, endIso: taipeiDayRange(dates[dates.length - 1]).endIso };
}

/**
 * One value of a CSV file. Numbers stay numbers. Text that a spreadsheet would run
 * as a formula gets a leading apostrophe, so it is only ever shown.
 */
export function csvCell(value) {
  if (typeof value === "number") return String(value);
  let text = String(value ?? "");
  if (/^[\s\p{Cc}]*[=+\-@＝＋－＠]/u.test(text) || /^[\t\r\n]/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

/** Excel only reads Chinese correctly from a CSV that starts with a byte order mark. */
const toCsv = rows => "\uFEFF" + rows.map(row => row.map(csvCell).join(",") + "\r\n").join("");

const summaryCells = summary => [
  summary.orderCount, summary.revenue, summary.paidAmount, summary.unpaidAmount, summary.unpaidCount,
  summary.orderCount - summary.storeOrderCount, summary.revenue - summary.storeOrderAmount,
  summary.storeOrderCount, summary.storeOrderAmount,
  summary.pendingCount, summary.pendingAmount, summary.cancelledCount, summary.cancelledPaidAmount,
];

function dailyRows(orders, dates) {
  const byDate = new Map(dates.map(date => [date, []]));
  for (const order of orders) byDate.get(taipeiDateString(new Date(order.created_at)))?.push(order);
  return [
    ["日期", "星期", "訂單數", "營業額", "已收款", "未收款", "未收款筆數", "線上點餐筆數", "線上點餐金額", "店內加單筆數", "店內加單金額",
      "待接單筆數（未計入）", "待接單金額（未計入）", "已取消筆數（未計入）", "已取消但仍標記已付款的金額（未計入）"],
    ...dates.map(date => [date, WEEKDAYS[new Date(date + "T00:00:00Z").getUTCDay()], ...summaryCells(summarizeDailyOrders(byDate.get(date)))]),
    ["合計", "", ...summaryCells(summarizeDailyOrders(orders))],
  ];
}

function dishRows(orders) {
  const { dishes } = summarizeDailyOrders(orders);
  const sum = field => dishes.reduce((total, dish) => total + dish[field], 0);
  return [
    ["排名", "菜色", "賣出份數", "金額（含加購）"],
    ...dishes.map((dish, index) => [index + 1, dish.name, dish.quantity, dish.amount]),
    ["合計", "", sum("quantity"), sum("amount")],
  ];
}

function orderRows(orders) {
  return [
    ["訂單編號", "下單時間", "來源", "取餐方式", "狀態", "付款", "餐點", "訂單金額", "計入營業額"],
    ...orders.map(order => {
      const { date, time } = taipeiParts(new Date(order.created_at));
      return [
        order.order_number, date + " " + time, SOURCE_LABELS[order.source || "online"] || order.source,
        order.fulfillment === "dine_in" ? "內用" : "外帶", STATUS_LABELS[order.status] || order.status,
        order.payment_status === "paid" ? "已付款" : "未付款",
        (order.order_items || []).map(item => item.product_name + " ×" + item.quantity).join("、"),
        order.total, COUNTED_ORDER_STATUSES.includes(order.status) ? order.total : 0,
      ];
    }),
    ["合計", "", "", "", "", "", "", "", summarizeDailyOrders(orders).revenue],
  ];
}

/** The file's text. Orders must be sorted oldest first. */
export function buildStatsCsv(kind, orders, dates) {
  return toCsv(kind === "daily" ? dailyRows(orders, dates) : kind === "dishes" ? dishRows(orders) : orderRows(orders));
}

/** "老張麵店_每日營業額_2026-12.csv", with the last day added while the month is not over. */
export function exportFileName(storeName, kind, month, dates) {
  const last = dates[dates.length - 1];
  const partial = shiftStatsDate(last, 1).startsWith(month) ? "（到" + Number(last.slice(8)) + "日）" : "";
  return storeName.replace(/[\\/:*?"<>|\p{Cc}\p{Cs}]/gu, " ").trim() + "_" + EXPORT_KINDS[kind] + "_" + month + partial + ".csv";
}
