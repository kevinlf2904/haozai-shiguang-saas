// Pickup-time rules, shared by the storefront and the merchant order screen.
// create_public_order enforces the same rules in the database
// (private.is_pickup_time_allowed); keep the two in step.
//
// - Same day only, on a fixed grid (store_settings.pickup_interval_minutes).
// - Never earlier than now + preparation time, nor than the moment the kitchen
//   can finish its first order after opening (slot open + preparation time).
// - Inside a business slot and before that slot closes.

import { STORE_TIME_ZONE, taipeiParts } from "./store-hours.mjs";

const MINUTE_MS = 60_000;
const DAY_MINUTES = 24 * 60;

/**
 * A customer picks a time and then fills in the rest of the form, so a time
 * that was offered stays valid for a few minutes after it leaves the list.
 */
export const PICKUP_GRACE_MINUTES = 5;

/** Spacings a store can choose; the check on store_settings.pickup_interval_minutes allows the same. */
export const PICKUP_INTERVALS = Object.freeze([10, 15, 20, 30]);

/**
 * True for a real moment written the way pickupTimeOptions() offers it. Date.parse
 * alone turns 30 February into 2 March, which the database would then refuse as
 * an unexpected error.
 */
export function isPickupTimestamp(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d:00\+08:00$/.test(value)) return false;
  const at = Date.parse(value);
  return !Number.isNaN(at) && new Date(at + 8 * 60 * MINUTE_MS).toISOString().slice(0, 19) === value.slice(0, 19);
}

const timeFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: STORE_TIME_ZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

/** "17:30" in Taipei time, or "" when the value is not a date. */
export function formatPickupTime(value) {
  const at = value ? new Date(value) : null;
  return at && !Number.isNaN(at.getTime()) ? timeFormatter.format(at) : "";
}

const toMinutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
const pad = value => String(value).padStart(2, "0");

// Every pickup time of today that respects the grid, business hours and
// opening + preparation time, whether or not it has already passed.
function todaysPickupTimes(settings, now) {
  const interval = settings?.pickup_interval_minutes;
  if (!interval) return [];
  const { date, day } = taipeiParts(now);
  if ((settings.closed_dates || []).includes(date)) return [];
  const hours = settings.weekly_hours || {};
  const slots = Object.keys(hours).length
    ? (hours[day] || []).map(slot => ({ open: toMinutes(slot.open), close: toMinutes(slot.close) }))
    : [{ open: 0, close: DAY_MINUTES }];
  const times = [];
  for (let minute = 0; minute < DAY_MINUTES; minute += interval) {
    if (!slots.some(slot => minute >= slot.open + settings.prep_time_minutes && minute < slot.close)) continue;
    const label = pad(Math.floor(minute / 60)) + ":" + pad(minute % 60);
    times.push({ value: date + "T" + label + ":00+08:00", label });
  }
  return times;
}

const isReachable = (value, settings, now, graceMinutes) =>
  Date.parse(value) >= now.getTime() + (settings.prep_time_minutes - graceMinutes) * MINUTE_MS;

/** Pickup times a customer can choose right now. Empty when the store has none. */
export function pickupTimeOptions(settings, now = new Date()) {
  return todaysPickupTimes(settings, now).filter(option => isReachable(option.value, settings, now, 0));
}

/** True while an already chosen time can still be submitted (includes the grace period). */
export function isPickupTimeAllowed(settings, value, now = new Date()) {
  return todaysPickupTimes(settings, now).some(option => option.value === value)
    && isReachable(value, settings, now, PICKUP_GRACE_MINUTES);
}

const kitchenRank = { pending: 0, accepted: 1, preparing: 1, ready: 2 };
const FINISHED = 3;

/**
 * Kitchen order: orders still waiting to be accepted first, so a new one is never
 * buried under a busy lunch; then orders to cook; then food waiting to be
 * collected, each earliest due first; then finished orders, newest first. Orders created
 * before due_at existed fall back to the time they were placed.
 */
export function sortOrdersByDueTime(orders) {
  const rank = order => kitchenRank[order.status] ?? FINISHED;
  const due = order => Date.parse(order.due_at || order.created_at) || 0;
  return [...orders].sort((a, b) => {
    if (rank(a) !== rank(b)) return rank(a) - rank(b);
    if (rank(a) === FINISHED) return (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0);
    return due(a) - due(b) || a.order_number - b.order_number;
  });
}

/** True when a query failed because the pickup-time columns do not exist. */
export function isPickupColumnUnavailable(error) {
  if (!error) return false;
  return error.code === "42703" || error.code === "PGRST204" ||
    /requested_pickup_at|due_at|pickup_interval_minutes/i.test(error.message || "");
}

/**
 * Runs `query` with the pickup-time columns added to `baseColumns`, and again
 * without them when the migration has not been applied yet (Netlify can deploy
 * main before it is), so menus, orders and tracking links keep working.
 */
export async function selectWithPickupColumns(query, pickupColumns, baseColumns) {
  const result = await query(pickupColumns + "," + baseColumns);
  if (!isPickupColumnUnavailable(result.error)) return result;
  console.warn("pickup_time_column_unavailable", JSON.stringify({ code: result.error.code || null }));
  return query(baseColumns);
}
