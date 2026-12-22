// Daily sales summary for the merchant back office. Days are Taiwan calendar
// days (Asia/Taipei, UTC+8 all year), the same "today" the storefront,
// the sold-out marker and create_public_order use.

/** Orders the store has taken on. Pending orders are not taken yet; cancelled ones never count. */
export const COUNTED_ORDER_STATUSES = Object.freeze(["accepted", "preparing", "ready", "completed"]);

/** True for a real calendar date written as YYYY-MM-DD (years 2000–2099). */
export function isValidStatsDate(value) {
  if (typeof value !== "string" || !/^20\d{2}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + "T00:00:00Z");
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** UTC instants for the start (inclusive) and end (exclusive) of a Taipei day. */
export function taipeiDayRange(date) {
  if (!isValidStatsDate(date)) return null;
  const start = new Date(date + "T00:00:00+08:00");
  return { startIso: start.toISOString(), endIso: new Date(start.getTime() + 86_400_000).toISOString() };
}

/** Calendar date `days` after `date` (negative for before). */
export function shiftStatsDate(date, days) {
  const parsed = new Date(date + "T00:00:00Z");
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

/**
 * Summarise one day's orders.
 * - Sales = total of every order the store accepted, whether or not it is marked paid.
 * - Pending and cancelled orders are reported separately and never added to sales.
 * - A dish's amount uses line_total, so paid add-ons are included in the dish.
 * Dishes are grouped by product; a renamed dish shows its latest name. Orders
 * must be sorted oldest first for that. Two live dishes that share a name (in
 * different categories) stay separate rows.
 * 'pending' and 'refunded' payments are reserved for online payment and cannot
 * occur yet; decide how they count here before enabling it.
 */
export function summarizeDailyOrders(orders = []) {
  const summary = {
    orderCount: 0, revenue: 0, paidAmount: 0, unpaidAmount: 0, unpaidCount: 0,
    pendingCount: 0, pendingAmount: 0, pendingPaidCount: 0, pendingPaidAmount: 0,
    cancelledCount: 0, cancelledPaidCount: 0, cancelledPaidAmount: 0,
    storeOrderCount: 0, storeOrderAmount: 0,
  };
  const dishes = new Map();

  for (const order of orders) {
    const total = Number(order.total) || 0;
    if (order.status === "pending") {
      summary.pendingCount += 1;
      summary.pendingAmount += total;
      if (order.payment_status === "paid") {
        summary.pendingPaidCount += 1;
        summary.pendingPaidAmount += total;
      }
      continue;
    }
    if (order.status === "cancelled") {
      summary.cancelledCount += 1;
      if (order.payment_status === "paid") {
        summary.cancelledPaidCount += 1;
        summary.cancelledPaidAmount += total;
      }
      continue;
    }
    if (!COUNTED_ORDER_STATUSES.includes(order.status)) continue;

    summary.orderCount += 1;
    summary.revenue += total;
    // Keyed in by the store (phone or counter); already part of the totals above.
    if (order.source && order.source !== "online") {
      summary.storeOrderCount += 1;
      summary.storeOrderAmount += total;
    }
    if (order.payment_status === "paid") {
      summary.paidAmount += total;
    } else {
      summary.unpaidAmount += total;
      summary.unpaidCount += 1;
    }
    for (const item of order.order_items || []) {
      // product_id becomes null once a dish is deleted; its name snapshot remains.
      const key = item.product_id ? "id:" + item.product_id : "name:" + item.product_name;
      const dish = dishes.get(key) || { key, name: item.product_name, quantity: 0, amount: 0 };
      dish.name = item.product_name;
      dish.quantity += Number(item.quantity) || 0;
      dish.amount += Number(item.line_total) || 0;
      dishes.set(key, dish);
    }
  }

  // A dish deleted and re-created the same day leaves lines without a product;
  // fold them into the live dish when the name points to exactly one. The order
  // line does not keep the category, so a deleted dish with a namesake in another
  // category is folded too; the sales total is not affected.
  for (const orphan of Array.from(dishes.values()).filter(dish => dish.key.startsWith("name:"))) {
    const matches = Array.from(dishes.values()).filter(dish => dish !== orphan && dish.name === orphan.name);
    if (matches.length !== 1) continue;
    matches[0].quantity += orphan.quantity;
    matches[0].amount += orphan.amount;
    dishes.delete(orphan.key);
  }

  return {
    ...summary,
    dishes: Array.from(dishes.values()).sort((a, b) =>
      b.quantity - a.quantity || b.amount - a.amount || a.name.localeCompare(b.name, "zh-Hant")),
  };
}
