import { randomUUID } from "node:crypto";
import { test, expect, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { phoneScreenshot } from "./phone-screenshot";

const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const customer = "E2E 自己取消";
const email = "e2e-owner@haoshiguang.test";
const password = "LocalOnly-E2E-Password-2026!";
let tenantId = "";
let restore: Record<string, unknown> | null = null;

// Its own network, so these orders do not use up the limit of the other tests.
test.use({ extraHTTPHeaders: { "x-nf-client-connection-ip": "203.0.113.77", "x-vercel-forwarded-for": "203.0.113.77" } });

test.beforeEach(async () => {
  tenantId = (await admin.from("tenants").select("id").eq("slug", "laozhang").single()).data!.id;
  restore = (await admin.from("store_settings")
    .select("is_accepting_orders,weekly_hours,closed_dates,announcement,announcement_until").eq("tenant_id", tenantId).single()).data!;
  expect((await admin.from("store_settings").update({ is_accepting_orders: true, weekly_hours: {}, closed_dates: [] })
    .eq("tenant_id", tenantId)).error).toBeNull();
});
test.afterEach(async () => {
  expect((await admin.from("orders").delete().eq("tenant_id", tenantId).eq("customer_name", customer)).error).toBeNull();
  if (restore) expect((await admin.from("store_settings").update(restore).eq("tenant_id", tenantId)).error).toBeNull();
  restore = null;
});

async function signIn(page: Page) {
  await page.goto("/merchant/login");
  await page.getByLabel("電子郵件").fill(email);
  await page.getByLabel("密碼").fill(password);
  await page.getByRole("button", { name: "登入管理後台" }).click();
  await expect(page).toHaveURL(/\/merchant\/orders$/);
}

/** Orders one bowl of rice without the menu page. */
async function placeOrder(page: Page, phone: string) {
  const { data: rice } = await admin.from("products").select("id").eq("tenant_id", tenantId).eq("name", "白飯").single();
  const response = await page.request.post("/api/orders", {
    headers: { "Idempotency-Key": randomUUID() },
    data: { storeSlug: "laozhang", customerName: customer, customerPhone: phone, fulfillment: "takeaway", items: [{ productId: rice!.id, quantity: 1 }] },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).order as { id: string; order_number: number; tracking_token: string };
}
const readOrder = async (id: string) => (await admin.from("orders").select("status,customer_cancelled_at").eq("id", id).single()).data!;

test("客人在接單前自己取消，接單頁看得出來；接單或收款後就不能自己取消", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const order = await placeOrder(page, "0988000001");
  const shop = await browser.newContext();
  const kitchen = await shop.newPage();
  await signIn(kitchen);
  const cardOf = (number: number) => kitchen.locator(".merchant-order-card").filter({ hasText: `訂單 #${number}` });
  await expect(cardOf(order.order_number).locator(".order-status")).toHaveText("待接單");
  const devices = async () => (await admin.from("order_ready_subscriptions").select("endpoint").eq("order_id", order.id)).data;
  expect((await page.request.post(`/api/orders/${order.tracking_token}/ready-notice`, {
    data: { endpoint: "https://fcm.googleapis.com/fcm/send/e2e-cancel", keys: { p256dh: "a", auth: "b" } },
  })).status()).toBe(200);
  expect(await devices()).toHaveLength(1);

  // Changing one's mind leaves the order alone.
  await page.goto("/order/" + order.tracking_token);
  const cancel = page.getByRole("region", { name: "取消訂單" });
  await cancel.getByRole("button", { name: "取消訂單" }).click();
  await phoneScreenshot(page, "customer-cancel-asking");
  await cancel.getByRole("button", { name: "先不要" }).click();
  expect((await readOrder(order.id)).status).toBe("pending");

  await cancel.getByRole("button", { name: "取消訂單" }).click();
  await cancel.getByRole("button", { name: "確定取消" }).click();
  await expect(page.locator(".tracking-status")).toContainText("您已取消這筆訂單");
  await expect(cancel).toHaveCount(0);
  await phoneScreenshot(page, "customer-cancelled");
  expect((await readOrder(order.id)).status).toBe("cancelled");
  expect((await readOrder(order.id)).customer_cancelled_at).not.toBeNull();
  expect(await devices()).toHaveLength(0);
  // Pressing twice (a lost answer) is not an error; a wrong link finds nothing.
  expect((await page.request.post(`/api/orders/${order.tracking_token}/cancel`)).status()).toBe(200);
  expect((await page.request.post(`/api/orders/${"0".repeat(64)}/cancel`)).status()).toBe(404);

  // Nor can the store take money for it from a screen that is still from before.
  const patch = (data: object) => kitchen.request.patch("/api/merchant/orders", { data: { orderId: order.id, ...data } });
  const late = await patch({ paymentStatus: "paid" });
  expect(late.status()).toBe(409);
  expect((await late.json()).error).toContain("已經取消");

  // The kitchen's screen is still from before: accepting is refused, and it catches up.
  await cardOf(order.order_number).getByRole("button", { name: "接受訂單" }).click();
  await expect(kitchen.locator(".merchant-orders-error")).toContainText(`訂單 #${order.order_number}：客人已經取消這筆訂單`);
  await expect(cardOf(order.order_number).locator(".order-status")).toHaveText("客人取消");
  await expect(cardOf(order.order_number).getByRole("button", { name: "接受訂單" })).toHaveCount(0);
  const banner = kitchen.locator(".new-order-banner.is-cancelled");
  await expect(banner).toContainText("#" + order.order_number);
  await phoneScreenshot(kitchen, "store-customer-cancelled");
  await banner.getByRole("button", { name: "知道了" }).click();
  await expect(banner).toHaveCount(0);

  // The store was faster: the customer's page, still showing the button, is told so.
  const accepted = await placeOrder(page, "0988000001");
  await page.goto("/order/" + accepted.tracking_token);
  await cancel.getByRole("button", { name: "取消訂單" }).click();
  expect((await admin.from("orders").update({ status: "accepted" }).eq("id", accepted.id)).error).toBeNull();
  await cancel.getByRole("button", { name: "確定取消" }).click();
  await expect(cancel.getByRole("alert")).toContainText("店家已經接單");
  await expect(cancel).toContainText("請直接聯絡店家");
  await expect(cancel.getByRole("button")).toHaveCount(0);
  await expect(page.locator(".tracking-status")).toContainText("店家已接單");
  await phoneScreenshot(page, "customer-cancel-too-late");
  expect(await readOrder(accepted.id)).toEqual({ status: "accepted", customer_cancelled_at: null });

  // Money already taken is settled at the counter.
  const paid = await placeOrder(page, "0988000001");
  expect((await admin.from("orders").update({ payment_status: "paid" }).eq("id", paid.id)).error).toBeNull();
  await page.goto("/order/" + paid.tracking_token);
  await expect(cancel).toContainText("請直接聯絡店家");
  await expect(cancel.getByRole("button")).toHaveCount(0);
  const refused = await page.request.post(`/api/orders/${paid.tracking_token}/cancel`);
  expect(refused.status()).toBe(409);
  expect((await refused.json()).error).toContain("已經收款");

  // Both at the same moment: exactly one of them counts.
  const contested = await placeOrder(page, "0988000001");
  const [byCustomer, byStore] = await Promise.all([
    page.request.post(`/api/orders/${contested.tracking_token}/cancel`),
    kitchen.request.patch("/api/merchant/orders", { data: { orderId: contested.id, status: "accepted" } }),
  ]);
  expect([byCustomer.status(), byStore.status()].sort()).toEqual([200, 409]);
  expect((await readOrder(contested.id)).status).toBe(byStore.status() === 200 ? "accepted" : "cancelled");
  await shop.close();
});

test("店家公告：只顯示今天的隔天自動消失，可以一直顯示，也可以移除", async ({ page, browser }) => {
  test.setTimeout(90_000);
  const text = "今天滷味提早賣完";
  const visitor = await browser.newContext();
  const menu = await visitor.newPage();
  const announcement = menu.locator(".store-announcement");
  const openMenu = async () => { await menu.goto("/store/laozhang"); await expect(menu.getByRole("button", { name: "飯類", exact: true })).toBeVisible(); };

  expect((await page.request.patch("/api/merchant/settings", { data: { tenantId, announcement: text, announcementTodayOnly: true } })).status()).toBe(401);
  await signIn(page);
  await page.goto("/merchant/settings");
  const card = page.getByRole("region", { name: "店家公告" });
  await expect(card).toContainText("目前沒有公告");
  await card.getByLabel("公告內容").fill(`  ${text} `);
  await card.getByRole("button", { name: "更新公告" }).click();
  await expect(card).toContainText("公告已更新");
  await expect(card).toContainText("今天結束後自動消失");
  await phoneScreenshot(page, "store-announcement-settings");
  await openMenu();
  await expect(announcement).toContainText(text);
  await phoneScreenshot(menu, "customer-announcement");

  // Saving the other settings leaves the announcement alone.
  await card.getByLabel("公告內容").fill("還沒決定");
  await expect(card).toContainText("還沒更新");
  await page.getByRole("button", { name: "儲存營業設定" }).click();
  await expect(page.getByText("營業設定已儲存")).toBeVisible();
  await expect(card.locator(".announcement-current")).toContainText(text);
  await openMenu();
  await expect(announcement).toContainText(text);

  // The next day nobody has to take it down.
  expect((await admin.from("store_settings").update({ announcement_until: "2026-01-01" }).eq("tenant_id", tenantId)).error).toBeNull();
  await openMenu();
  await expect(announcement).toHaveCount(0);
  await page.reload();
  await expect(card).toContainText("已經過期");
  await card.getByLabel("公告顯示多久").selectOption("always");
  await card.getByRole("button", { name: "更新公告" }).click();
  await expect(card).toContainText("公告已更新");
  await openMenu();
  await expect(announcement).toContainText(text);
  expect((await admin.from("store_settings").select("announcement_until").eq("tenant_id", tenantId).single()).data).toEqual({ announcement_until: null });

  expect((await page.request.patch("/api/merchant/settings", { data: { tenantId, announcement: "字".repeat(61), announcementTodayOnly: true } })).status()).toBe(400);
  await card.getByLabel("公告顯示多久").selectOption("today");
  await expect(card).toContainText("還沒更新");
  await card.getByLabel("公告內容").fill("");
  await expect(card).toContainText("還沒移除");
  await card.getByRole("button", { name: "移除公告" }).click();
  await expect(card).toContainText("目前沒有公告");
  await openMenu();
  await expect(announcement).toHaveCount(0);
  await visitor.close();
});
