// Store schedule and "sold out today" helpers. Everything is decided in Taiwan
// time (Asia/Taipei), matching create_public_order and the sold-out trigger in
// the database, so the browser, the API and the database agree on "today".

export const STORE_TIME_ZONE = "Asia/Taipei";

const formatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: STORE_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
  weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});

/** Taipei calendar date (YYYY-MM-DD), weekday key (mon…sun) and time (HH:MM). */
export function taipeiParts(at = new Date()) {
  const parts = formatter.formatToParts(at);
  const get = type => parts.find(part => part.type === type)?.value || "";
  return {
    date: get("year") + "-" + get("month") + "-" + get("day"),
    day: get("weekday").toLowerCase().slice(0, 3),
    time: get("hour") + ":" + get("minute"),
  };
}

export function taipeiDateString(at = new Date()) {
  return taipeiParts(at).date;
}

/**
 * True when `at` falls inside the store's configured hours and is not a closed
 * date. A store with no weekly hours configured is never closed by schedule.
 * The manual on/off switch (is_accepting_orders) is not considered here.
 */
export function isWithinBusinessHours(settings, at = new Date()) {
  if (!settings) return false;
  const { date, day, time } = taipeiParts(at);
  if ((settings.closed_dates || []).includes(date)) return false;
  const hours = settings.weekly_hours || {};
  if (!Object.keys(hours).length) return true;
  return (hours[day] || []).some(slot => time >= slot.open && time < slot.close);
}

/** True when customers can place an order right now. */
export function isStoreOpenAt(settings, at = new Date()) {
  return Boolean(settings && settings.is_accepting_orders) && isWithinBusinessHours(settings, at);
}

/** True when a product's sold_out_on marker is today's Taipei date. */
export function isSoldOutToday(soldOutOn, at = new Date()) {
  return typeof soldOutOn === "string" && soldOutOn.slice(0, 10) === taipeiDateString(at);
}

/**
 * True when products.sold_out_on cannot be read: the migration has not been
 * applied yet (Netlify can deploy main before it is). Callers then fall back to
 * the old column list so menus keep working.
 */
export function isSoldOutColumnUnavailable(error) {
  if (!error) return false;
  const unavailable = error.code === "42703" || error.code === "PGRST204" || error.code === "42501" ||
    /column .*sold_out_on.* does not exist|could not find the .*sold_out_on.* column|permission denied for (table|column)/i.test(error.message || "");
  if (unavailable) console.warn("product_sold_out_column_unavailable", JSON.stringify({ code: error.code || null }));
  return unavailable;
}
