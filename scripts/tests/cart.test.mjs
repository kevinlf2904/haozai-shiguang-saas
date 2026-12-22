import test from "node:test";
import assert from "node:assert/strict";
import {
  addToCart, buildCartLine, CART_MAX_AGE_MS, MAX_QUANTITY, orderItems, parseSavedCart, pruneSavedCart, rebuildCart, rebuildNotice, refreshCart, selectionSummary, serializeCart, setLineNote, splitLine,
} from "../../src/lib/cart.mjs";

const staple = {
  id: "g1", name: "主食", selection_type: "single", is_required: true, min_selections: 1, max_selections: 1, sort_order: 0,
  options: [{ id: "o1", name: "白飯", price_delta: 0, sort_order: 0 }, { id: "o2", name: "炒飯", price_delta: 30, sort_order: 1 }],
};
const extras = {
  id: "g2", name: "加料", selection_type: "multiple", is_required: false, min_selections: 0, max_selections: 2, sort_order: 1,
  options: [{ id: "o3", name: "滷蛋", price_delta: 15, sort_order: 0 }, { id: "o4", name: "青菜", price_delta: 10, sort_order: 1 }],
};
const dish = (id, name, price, modifierGroups = [], more = {}) => ({
  id, name, price, category_id: "c1", description: "", is_available: true, sort_order: 0, modifierGroups, ...more,
});
const noodles = dish("p1", "海鮮湯麵", 180);
const pork = dish("p2", "燒肉飯", 70, [staple, extras]);
const menu = [noodles, pork];
const upgraded = [{ groupId: "g2", optionIds: ["o4", "o3"] }, { groupId: "g1", optionIds: ["o2"] }];
const cart = addToCart(addToCart(addToCart([], noodles, []), noodles, []), pork, upgraded);

test("the same dish and options share a line; the order of ticking does not matter", () => {
  assert.deepEqual(cart.map(line => [line.item.name, line.quantity, line.unitPrice, line.invalid]),
    [["海鮮湯麵", 2, 180, false], ["燒肉飯", 1, 125, false]]);
  const again = addToCart(cart, pork, [{ groupId: "g1", optionIds: ["o2"] }, { groupId: "g2", optionIds: ["o3", "o4"] }]);
  assert.equal(again.length, 2);
  assert.equal(again[1].quantity, 2);
  assert.equal(selectionSummary(pork, cart[1].selections), "主食：炒飯 · 加料：滷蛋、青菜");
  assert.deepEqual(orderItems(cart)[0], { productId: "p1", quantity: 2, selections: [] });
});

test("one bowl can get its own note; the rest of the line stays as it was", () => {
  let noted = splitLine(cart, cart[0].key);
  assert.deepEqual(noted.map(line => [line.item.name, line.quantity]), [["海鮮湯麵", 1], ["海鮮湯麵", 1], ["燒肉飯", 1]]);
  assert.equal(new Set(noted.map(line => line.key)).size, 3);
  noted = setLineNote(noted, noted[1].key, "不要蔥");
  // Another one goes to the line without a note, or to a new line when all have one.
  noted = addToCart(noted, noodles, []);
  assert.deepEqual(noted.map(line => [line.quantity, line.note]), [[2, ""], [1, "不要蔥"], [1, ""]]);
  const both = addToCart(setLineNote(noted, noted[0].key, "加辣"), noodles, []);
  assert.deepEqual(both.map(line => [line.item.name, line.quantity, line.note]),
    [["海鮮湯麵", 2, "加辣"], ["海鮮湯麵", 1, "不要蔥"], ["燒肉飯", 1, ""], ["海鮮湯麵", 1, ""]]);
  assert.equal(new Set(both.map(line => line.key)).size, 4);
  assert.deepEqual(orderItems(noted).map(item => item.note), [undefined, "不要蔥", undefined]);
  assert.equal(splitLine(noted, noted[1].key).length, 3, "a single portion cannot be split");
  assert.deepEqual(refreshCart(noted, menu), noted);
});

test("notes and separate lines survive a reload and come back when ordering again", () => {
  const split = splitLine(cart, cart[0].key);
  const read = lines => rebuildCart(parseSavedCart(serializeCart(lines, 1), CART_MAX_AGE_MS, 1), menu, { onlyOrderable: true }).lines;
  // Two lines that still look the same must not melt into one portion.
  assert.deepEqual(read(split).map(line => line.quantity), [1, 1, 1]);
  assert.deepEqual(read(setLineNote(split, split[1].key, "不要蔥")).map(line => line.note), ["", "不要蔥", ""]);
  const tampered = JSON.stringify({ v: 1, savedAt: 1, lines: [{ productId: "p1", name: "a", quantity: 1, selections: [], note: "字".repeat(101) }] });
  assert.deepEqual(parseSavedCart(tampered, CART_MAX_AGE_MS, 1), []);
});

test("one line never goes above what the database accepts", () => {
  let full = [buildCartLine(noodles, [], MAX_QUANTITY)];
  full = addToCart(full, noodles, []);
  assert.equal(full[0].quantity, MAX_QUANTITY);
  assert.equal(rebuildCart(parseSavedCart(serializeCart(full, 1), CART_MAX_AGE_MS, 1), menu).lines[0].quantity, MAX_QUANTITY);
});

test("incomplete, unknown and excessive options are marked invalid", () => {
  assert.equal(buildCartLine(pork, []).invalid, true);
  assert.equal(buildCartLine(pork, [{ groupId: "g1", optionIds: ["gone"] }]).invalid, true);
  assert.equal(buildCartLine(pork, [{ groupId: "g1", optionIds: ["o1", "o2"] }]).invalid, true);
  assert.equal(buildCartLine(pork, [{ groupId: "g1", optionIds: ["o1"] }, { groupId: "other", optionIds: ["x"] }]).invalid, true);
  assert.equal(buildCartLine(pork, [{ groupId: "g1", optionIds: ["o1"] }]).invalid, false);
});

test("a cart survives a reload unchanged when the menu did not change", () => {
  const rebuilt = rebuildCart(parseSavedCart(serializeCart(cart, 1000), CART_MAX_AGE_MS, 2000), menu);
  assert.deepEqual(rebuilt.lines, cart);
  assert.equal(rebuildNotice(rebuilt), "");
});

test("only dishes, options and quantities are written to the browser", () => {
  const saved = JSON.parse(serializeCart(cart, 1000));
  assert.deepEqual(Object.keys(saved).sort(), ["lines", "savedAt", "v"]);
  for (const line of saved.lines) assert.deepEqual(Object.keys(line).sort(), ["name", "productId", "quantity", "selections", "unitPrice"]);
});

test("old, future or damaged saved carts are ignored", () => {
  const text = serializeCart(cart, 1_000_000_000);
  assert.equal(parseSavedCart(text, CART_MAX_AGE_MS, 1_000_000_000 + CART_MAX_AGE_MS).length, 2);
  assert.equal(parseSavedCart(text, CART_MAX_AGE_MS, 1_000_000_001 + CART_MAX_AGE_MS).length, 0);
  assert.equal(parseSavedCart(text, CART_MAX_AGE_MS, 900_000_000).length, 0);
  for (const bad of [null, "", "{", "[]", "null", '{"v":2}', '{"v":1,"savedAt":1,"lines":{}}']) assert.deepEqual(parseSavedCart(bad, CART_MAX_AGE_MS, 1), []);
  const lines = [
    { productId: "p1", name: "a", quantity: 0, selections: [] }, { productId: "p1", name: "a", quantity: 100, selections: [] },
    { productId: "p1", name: "a", quantity: 1.5, selections: [] }, { productId: 5, name: "a", quantity: 1, selections: [] },
    { productId: "p1", name: "a", quantity: 1, selections: [{ groupId: "g1" }] }, null,
    { productId: "p1", name: "a", quantity: 99, selections: [] },
  ];
  assert.equal(parseSavedCart(JSON.stringify({ v: 1, savedAt: 1, lines }), CART_MAX_AGE_MS, 1).length, 1);
});

const later = [
  dish("p2", "燒肉飯", 80, [staple, extras]),
  dish("p3", "豬肝湯", 60, [], { sold_out_today: true }),
  dish("p4", "麻醬麵", 60, [staple]),
];
const saved = parseSavedCart(serializeCart([
  ...cart, buildCartLine(dish("p3", "豬肝湯", 60), []), buildCartLine(dish("p4", "麻醬麵", 60), []),
], 1), CART_MAX_AGE_MS, 1);

test("after a reload, sold-out and changed dishes stay in the cart but cannot be ordered", () => {
  const rebuilt = rebuildCart(saved, later);
  assert.deepEqual(rebuilt.lines.map(line => [line.item.name, line.unitPrice, line.soldOut, line.invalid]),
    [["燒肉飯", 135, false, false], ["豬肝湯", 60, true, true], ["麻醬麵", 60, false, true]]);
  assert.equal(rebuildNotice(rebuilt), "「海鮮湯麵」已經沒有供應，沒有放進購物車。部分餐點的價格有調整，請以購物車顯示的金額為準。");
});

test("ordering again brings back only what can be ordered now, and says what is missing", () => {
  const rebuilt = rebuildCart(saved, later, { onlyOrderable: true });
  assert.deepEqual(rebuilt.lines.map(line => line.item.name), ["燒肉飯"]);
  assert.equal(rebuildNotice(rebuilt, { onlyOrderable: true }),
    "「海鮮湯麵」已經沒有供應；「豬肝湯」今天已售完；「麻醬麵」的規格已更新，請從菜單重新選擇，沒有放進購物車。部分餐點的價格有調整，請以購物車顯示的金額為準。");
});

test("an open page follows menu changes", () => {
  const next = refreshCart(cart, later);
  assert.deepEqual(next.map(line => [line.item.name, line.quantity, line.unitPrice]), [["燒肉飯", 1, 135]]);
  const withoutOption = dish("p2", "燒肉飯", 80, [{ ...staple, options: [staple.options[0]] }]);
  const [line] = refreshCart(cart, [withoutOption]);
  assert.equal(line.invalid, true);
  assert.equal(line.unitPrice, 125);
});

test("a dish that left the menu is also taken out of the saved cart", () => {
  const text = serializeCart(cart, 5);
  assert.equal(pruneSavedCart(text, menu), text);
  const pruned = pruneSavedCart(text, later);
  assert.deepEqual(parseSavedCart(pruned, CART_MAX_AGE_MS, 5).map(line => line.name), ["燒肉飯"]);
  assert.equal(JSON.parse(pruned).savedAt, 5);
  assert.equal(pruneSavedCart(text, []), null);
  assert.equal(pruneSavedCart(null, menu), null);
});
