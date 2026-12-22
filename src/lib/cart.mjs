// Cart rules shared by the customer menu and the store's 加單 page, and the cart
// kept in the customer's browser. Prices here are for display only: the database
// prices every order again.
//
// Only dishes, options, quantities and the note of each dish are kept in the
// browser. Name, phone, table and the note for the whole order are never saved.

import { cleanItemNote, MAX_ITEM_NOTE } from "./item-notes.mjs";

/** The database accepts at most this many of one line. */
export const MAX_QUANTITY = 99;
/** ... and this many lines in one order. */
export const MAX_LINES = 30;

/** Unit price with the chosen options, or null when a choice no longer exists. */
export function calculateConfiguredPrice(item, selections) {
  let total = item.price;
  for (const selection of selections) {
    const group = item.modifierGroups.find(candidate => candidate.id === selection.groupId);
    if (!group) return null;
    for (const id of selection.optionIds) {
      const option = group.options.find(candidate => candidate.id === id);
      if (!option) return null;
      total += option.price_delta;
    }
  }
  return total >= 0 ? total : null;
}

const selectedIds = (selections, groupId) => selections.find(item => item.groupId === groupId)?.optionIds || [];

/** True when the choices satisfy every option group of the dish. */
export function selectionsAreValid(item, selections) {
  if (new Set(selections.map(selection => selection.groupId)).size !== selections.length) return false;
  for (const group of item.modifierGroups) {
    const ids = selectedIds(selections, group.id);
    if (new Set(ids).size !== ids.length || ids.some(id => !group.options.some(option => option.id === id))) return false;
    if (ids.length < (group.is_required ? group.min_selections : 0) || ids.length > group.max_selections) return false;
    if (group.selection_type === "single" && ids.length > 1) return false;
  }
  return selections.every(selection => item.modifierGroups.some(group => group.id === selection.groupId));
}

/** "主食：白飯 · 加料：滷蛋、青菜" */
export function selectionSummary(item, selections) {
  return selections.flatMap(selection => {
    const group = item.modifierGroups.find(candidate => candidate.id === selection.groupId);
    if (!group) return [];
    const names = selection.optionIds.map(id => group.options.find(option => option.id === id)?.name).filter(Boolean);
    return names.length ? [group.name + "：" + names.join("、")] : [];
  }).join(" · ");
}

/** Same dish with the same options is one cart line, whatever order they were ticked in. */
export function normalizeSelections(selections) {
  return selections.map(selection => ({ groupId: selection.groupId, optionIds: [...selection.optionIds].sort() }))
    .sort((a, b) => a.groupId.localeCompare(b.groupId));
}

export function cartLineKey(productId, normalizedSelections) {
  return productId + ":" + JSON.stringify(normalizedSelections);
}

/** A new or restored cart line, checked against the current menu. */
export function buildCartLine(item, selections, quantity = 1, note = "") {
  const normalized = normalizeSelections(selections);
  const price = calculateConfiguredPrice(item, normalized);
  const soldOut = Boolean(item.sold_out_today);
  return {
    key: cartLineKey(item.id, normalized), item, quantity, note, selections: normalized, unitPrice: price ?? item.price,
    soldOut, invalid: soldOut || price === null || !selectionsAreValid(item, normalized),
  };
}

// The same dish can take several lines, each with its own note, so its key may be taken.
function freeKey(cart, key) {
  let free = key;
  for (let n = 2; cart.some(line => line.key === free); n += 1) free = key + "#" + n;
  return free;
}

/** Adds one of a dish: more of the same line, or a new line. A line with a note is left as it is. */
export function addToCart(cart, item, selections) {
  const line = buildCartLine(item, selections);
  const same = cart.find(current => cartLineKey(current.item.id, current.selections) === line.key && !cleanItemNote(current.note));
  if (!same) return [...cart, { ...line, key: freeKey(cart, line.key) }];
  return cart.map(current => current === same
    ? { ...line, key: same.key, quantity: Math.min(MAX_QUANTITY, same.quantity + 1) } : current);
}

export function setLineNote(cart, key, note) {
  return cart.map(line => line.key === key ? { ...line, note: note.slice(0, MAX_ITEM_NOTE) } : line);
}

/** Takes one portion out of a line, so it can have a note of its own. */
export function splitLine(cart, key) {
  if (cart.length >= MAX_LINES) return cart;
  return cart.flatMap(line => line.key === key && line.quantity > 1
    ? [{ ...line, quantity: line.quantity - 1 }, { ...line, key: freeKey(cart, line.key), quantity: 1, note: "" }] : [line]);
}

/** Re-checks a cart after the menu was read again; dishes no longer on it drop out. */
export function refreshCart(cart, menu) {
  return cart.flatMap(line => {
    const item = menu.find(product => product.id === line.item.id);
    if (!item) return [];
    const next = { ...buildCartLine(item, line.selections, line.quantity, line.note), key: line.key };
    // Keep the last known price of a line whose options are gone; it cannot be ordered anyway.
    return [{ ...next, unitPrice: calculateConfiguredPrice(item, line.selections) ?? line.unitPrice }];
  });
}

/** What the order API expects for each line. */
export function orderItems(cart) {
  return cart.map(line => {
    const note = cleanItemNote(line.note);
    return {
      productId: line.item.id, quantity: line.quantity,
      selections: line.selections.map(selection => ({ groupId: selection.groupId, optionIds: selection.optionIds })),
      ...(note ? { note } : {}),
    };
  });
}

// ---- Kept in the customer's browser ----

/** An unfinished cart is kept this long after its last change. */
export const CART_MAX_AGE_MS = 6 * 60 * 60 * 1000;
/** 「再點一次」 remembers the last order this long. */
export const LAST_ORDER_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

/** The cart as text for localStorage. The dish name is only used to say what is gone. */
export function serializeCart(cart, now = Date.now()) {
  return JSON.stringify({
    v: 1, savedAt: now,
    lines: cart.map(line => ({
      productId: line.item.id, name: line.item.name, unitPrice: line.unitPrice, quantity: line.quantity, selections: line.selections,
      ...(line.note ? { note: line.note } : {}),
    })),
  });
}

const isText = (value, max) => typeof value === "string" && value.length > 0 && value.length <= max;

/** Reads serializeCart() text. Anything unexpected or too old gives an empty list. */
export function parseSavedCart(text, maxAgeMs, now = Date.now()) {
  let saved;
  try { saved = JSON.parse(text || "null"); } catch { return []; }
  if (!saved || saved.v !== 1 || !Array.isArray(saved.lines)) return [];
  if (typeof saved.savedAt !== "number" || now - saved.savedAt > maxAgeMs || saved.savedAt - now > 60_000) return [];
  return saved.lines.slice(0, MAX_LINES).filter(line => line && isText(line.productId, 36) && isText(line.name, 100)
    && Number.isInteger(line.quantity) && line.quantity >= 1 && line.quantity <= MAX_QUANTITY
    && (line.note === undefined || isText(line.note, MAX_ITEM_NOTE))
    && Array.isArray(line.selections) && line.selections.length <= 20
    && line.selections.every(selection => selection && isText(selection.groupId, 36) && Array.isArray(selection.optionIds)
      && selection.optionIds.length <= 20 && selection.optionIds.every(id => isText(id, 36))));
}

/** Saved text without the dishes that left the menu, so they do not come back unnoticed later. */
export function pruneSavedCart(text, menu) {
  const lines = parseSavedCart(text, Infinity);
  const kept = lines.filter(line => menu.some(product => product.id === line.productId));
  if (kept.length === lines.length) return text;
  return kept.length ? JSON.stringify({ ...JSON.parse(text), lines: kept }) : null;
}

/**
 * Turns saved lines back into a cart, using today's menu and prices.
 * - removed: dishes no longer on the menu; soldOut: sold out today; changed: options that must be chosen again.
 * - onlyOrderable (再點一次) leaves sold-out and changed dishes out; otherwise (page
 *   reload) they stay in the cart, marked, just as when it happens while the page is open.
 */
export function rebuildCart(savedLines, menu, { onlyOrderable = false } = {}) {
  const result = { lines: [], removed: [], soldOut: [], changed: [], repriced: false };
  for (const saved of savedLines) {
    const item = menu.find(product => product.id === saved.productId);
    if (!item) { result.removed.push(saved.name); continue; }
    const line = buildCartLine(item, saved.selections, saved.quantity, saved.note);
    if (line.soldOut) result.soldOut.push(item.name);
    else if (line.invalid) result.changed.push(item.name);
    if (line.invalid && onlyOrderable) continue;
    if (!line.invalid && typeof saved.unitPrice === "number" && saved.unitPrice !== line.unitPrice) result.repriced = true;
    result.lines.push({ ...line, key: freeKey(result.lines, line.key) });
  }
  return result;
}

const quoted = names => [...new Set(names)].map(name => "「" + name + "」").join("");

/** One sentence for the customer about what is different from last time; "" when nothing is. */
export function rebuildNotice(result, { onlyOrderable = false } = {}) {
  const parts = [];
  if (result.removed.length) parts.push(quoted(result.removed) + "已經沒有供應");
  if (onlyOrderable) {
    if (result.soldOut.length) parts.push(quoted(result.soldOut) + "今天已售完");
    if (result.changed.length) parts.push(quoted(result.changed) + "的規格已更新，請從菜單重新選擇");
  }
  const missing = parts.length ? parts.join("；") + "，沒有放進購物車。" : "";
  return missing + (result.repriced ? "部分餐點的價格有調整，請以購物車顯示的金額為準。" : "");
}
