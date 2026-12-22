// Checks an order keyed in by the store (店內加單) before it goes to
// create_merchant_order, which checks everything again and sets the prices.

import { cleanItemNote } from "./item-notes.mjs";
import { normalizePhoneNumber } from "./phone-normalization.mjs";
import { taipeiDateString } from "./store-hours.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Orders the store keyed in itself, with the label shown on the order screen. */
export const STORE_ORDER_SOURCES = Object.freeze({ phone: "電話", walk_in: "現場" });

const isUuid = value => typeof value === "string" && UUID.test(value);
const optionalText = value => value === undefined || value === null ? "" : typeof value === "string" ? value.trim() : null;

function parseItems(raw) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 30) return null;
  const items = [];
  for (const line of raw) {
    if (!line || !isUuid(line.productId) || !Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 99) return null;
    const selections = line.selections ?? [];
    if (!Array.isArray(selections) || selections.length > 20) return null;
    if (selections.some(selection => !selection || !isUuid(selection.groupId) || !Array.isArray(selection.optionIds)
      || selection.optionIds.length > 20 || !selection.optionIds.every(isUuid))) return null;
    const note = cleanItemNote(line.note);
    if (note === null) return null;
    items.push({
      product_id: line.productId, quantity: line.quantity,
      selections: selections.map(selection => ({ group_id: selection.groupId, option_ids: selection.optionIds })),
      ...(note ? { note } : {}),
    });
  }
  return items;
}

/** Returns { value } ready for the database, or { error } with a message for the store. */
export function parseMerchantOrder(body, now = new Date()) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { error: "請確認訂單資料格式。" };
  if (!isUuid(body.tenantId)) return { error: "店家識別碼格式錯誤。" };
  if (typeof body.source !== "string" || !Object.hasOwn(STORE_ORDER_SOURCES, body.source)) return { error: "請選擇電話或現場點餐。" };
  if (body.fulfillment !== "takeaway" && body.fulfillment !== "dine_in") return { error: "請選擇取餐方式。" };
  if (typeof body.isPaid !== "boolean" || typeof body.isCompleted !== "boolean") return { error: "請確認訂單資料格式。" };

  const customerName = optionalText(body.customerName);
  if (customerName === null || customerName.length > 60) return { error: "稱呼不可超過 60 個字。" };
  const phoneText = optionalText(body.customerPhone);
  const customerPhone = phoneText === null ? null : normalizePhoneNumber(phoneText);
  // Text without a single digit is a mistake too, not an empty phone number.
  if (customerPhone === null || (phoneText !== "" && (customerPhone.length < 8 || customerPhone.length > 15))) {
    return { error: "聯絡電話格式不正確，不需要可以留空。" };
  }
  const tableLabel = optionalText(body.tableLabel);
  if (tableLabel === null || tableLabel.length > 20) return { error: "桌號不可超過 20 個字。" };
  const note = optionalText(body.note);
  if (note === null || note.length > 500) return { error: "備註不可超過 500 字。" };
  const pickupTime = optionalText(body.pickupTime);
  if (pickupTime === null || (pickupTime !== "" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(pickupTime))) return { error: "取餐時間格式錯誤。" };
  const items = parseItems(body.items);
  if (!items) return { error: "訂單需要 1 至 30 項餐點，每項最多 99 份，單品備註最多 100 個字。" };

  return {
    value: {
      tenantId: body.tenantId, source: body.source, customerName, customerPhone, fulfillment: body.fulfillment,
      tableLabel: body.fulfillment === "dine_in" ? tableLabel : "", note,
      // Times are always today in Taiwan; the database refuses one that has passed.
      pickupAt: pickupTime && body.fulfillment === "takeaway" && !body.isCompleted
        ? taipeiDateString(now) + "T" + pickupTime + ":00+08:00" : null,
      isPaid: body.isPaid, isCompleted: body.isCompleted, items,
    },
  };
}
