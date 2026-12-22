import test from "node:test";
import assert from "node:assert/strict";
import { parseMerchantOrder } from "../../src/lib/merchant-order.mjs";

const id = n => `71d0a7e0-1500-4000-8000-00000000000${n}`;
const base = {
  tenantId: id(1), source: "phone", fulfillment: "takeaway", isPaid: false, isCompleted: false,
  items: [{ productId: id(2), quantity: 2, selections: [{ groupId: id(3), optionIds: [id(4)] }] }],
};
// 01:30 on 23 December in Taipei, still the 22nd in UTC.
const now = new Date("2026-12-22T17:30:00Z");

test("a minimal phone order is accepted", () => {
  assert.deepEqual(parseMerchantOrder(base, now).value, {
    tenantId: id(1), source: "phone", customerName: "", customerPhone: "", fulfillment: "takeaway", tableLabel: "", note: "",
    pickupAt: null, isPaid: false, isCompleted: false,
    items: [{ product_id: id(2), quantity: 2, selections: [{ group_id: id(3), option_ids: [id(4)] }] }],
  });
});

test("the pickup time means today in Taiwan and only applies to food still to be collected", () => {
  assert.equal(parseMerchantOrder({ ...base, pickupTime: "18:05" }, now).value.pickupAt, "2026-12-23T18:05:00+08:00");
  assert.equal(parseMerchantOrder({ ...base, pickupTime: "18:05", fulfillment: "dine_in" }, now).value.pickupAt, null);
  assert.equal(parseMerchantOrder({ ...base, pickupTime: "18:05", isCompleted: true }, now).value.pickupAt, null);
});

test("optional details are trimmed, and a table only belongs to a dine-in order", () => {
  const details = { customerName: " 王小姐 ", customerPhone: "0912-345-678", tableLabel: " 3 ", note: " 少油 " };
  const dineIn = parseMerchantOrder({ ...base, ...details, fulfillment: "dine_in" }, now).value;
  assert.deepEqual([dineIn.customerName, dineIn.customerPhone, dineIn.tableLabel, dineIn.note], ["王小姐", "0912345678", "3", "少油"]);
  assert.equal(parseMerchantOrder({ ...base, ...details }, now).value.tableLabel, "");
});

test("each dish may carry a note", () => {
  const items = [{ ...base.items[0], note: " 不要蔥 " }, { ...base.items[0], note: "" }];
  assert.deepEqual(parseMerchantOrder({ ...base, items }, now).value.items.map(item => item.note), ["不要蔥", undefined]);
});

test("bad input is refused with a message", () => {
  const item = base.items[0];
  for (const change of [
    { tenantId: "x" }, { source: "online" }, { source: "toString" }, { fulfillment: "delivery" }, { isPaid: "yes" }, { isCompleted: undefined },
    { customerName: "a".repeat(61) }, { customerName: 5 }, { customerPhone: "123" }, { customerPhone: "王小姐" }, { tableLabel: "a".repeat(21) },
    { note: "a".repeat(501) }, { pickupTime: "25:00" }, { pickupTime: 5 }, { items: [] }, { items: Array(31).fill(item) },
    { items: [{ ...item, quantity: 0 }] }, { items: [{ ...item, quantity: 100 }] }, { items: [{ ...item, productId: "x" }] }, { items: [null] },
    { items: [{ ...item, note: "a".repeat(101) }] }, { items: [{ ...item, note: 5 }] },
    { items: [{ ...item, selections: [{ groupId: id(3), optionIds: ["x"] }] }] },
  ]) {
    const result = parseMerchantOrder({ ...base, ...change }, now);
    assert.equal(result.value, undefined, JSON.stringify(change).slice(0, 80));
    assert.equal(typeof result.error, "string");
  }
  for (const body of [null, [], "x"]) assert.equal(typeof parseMerchantOrder(body, now).error, "string");
});
