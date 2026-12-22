import { test, expect } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { phoneScreenshot } from "./phone-screenshot";

const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const customer = "E2E 餐好通知";
const email = "e2e-owner@haoshiguang.test";
const password = "LocalOnly-E2E-Password-2026!";
const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";

let otherUserId = "";
let restore: { tenantId: string; settings: Record<string, unknown> } | null = null;

test.afterEach(async () => {
  if (otherUserId) await admin.auth.admin.deleteUser(otherUserId);
  otherUserId = "";
  await admin.from("push_subscriptions").delete().like("endpoint", "%/e2e-nobody");
  if (!restore) return;
  const { tenantId, settings } = restore;
  restore = null;
  expect((await admin.from("orders").delete().eq("tenant_id", tenantId).eq("customer_name", customer)).error).toBeNull();
  expect((await admin.from("store_settings").update(settings).eq("tenant_id", tenantId)).error).toBeNull();
});

test("單品備註一路帶到廚房；客人開啟通知後，餐好時送一次通知並清掉裝置紀錄", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const { data: tenant } = await admin.from("tenants").select("id").eq("slug", "laozhang").single();
  const { data: settings } = await admin.from("store_settings").select("is_accepting_orders,weekly_hours,closed_dates").eq("tenant_id", tenant!.id).single();
  restore = { tenantId: tenant!.id, settings: settings! };
  expect((await admin.from("store_settings").update({ is_accepting_orders: true, weekly_hours: {}, closed_dates: [] }).eq("tenant_id", tenant!.id)).error).toBeNull();

  // A test browser has no push service, so the device's answers are stood in for.
  // The address below belongs to nobody: the send itself is expected to fail.
  await page.addInitScript(() => {
    const endpoint = "https://fcm.googleapis.com/fcm/send/e2e-nobody";
    const subscription = { endpoint, unsubscribe: async () => { localStorage.removeItem("e2e_push"); return true; }, toJSON: () => ({ endpoint, keys: { p256dh: "e2e", auth: "e2e" } }) } as unknown as PushSubscription;
    PushManager.prototype.getSubscription = async () => localStorage.getItem("e2e_push") ? subscription : null;
    PushManager.prototype.subscribe = async () => { localStorage.setItem("e2e_push", "1"); return subscription; };
    Object.defineProperty(Notification, "permission", { configurable: true, get: () => localStorage.getItem("e2e_allowed") ? "granted" : "default" });
    Notification.requestPermission = async () => { localStorage.setItem("e2e_allowed", "1"); return "granted"; };
  });

  // Two bowls of rice, one of them without scallions.
  await page.goto("/store/laozhang");
  await page.getByRole("button", { name: "飯類", exact: true }).click();
  await page.getByRole("button", { name: "加入白飯" }).click();
  await page.getByRole("button", { name: "加入白飯" }).click();
  const lines = page.locator(".cart-line");
  await expect(lines).toHaveCount(1);
  await page.getByRole("button", { name: "其中 1 份要分開寫" }).click();
  await expect(lines).toHaveCount(2);
  await lines.nth(1).getByLabel("白飯的備註").fill("不要蔥");
  await phoneScreenshot(page, "customer-item-notes");
  await page.reload();
  await expect(lines.nth(0).getByLabel("白飯的備註")).toHaveValue("");
  await expect(lines.nth(1).getByLabel("白飯的備註")).toHaveValue("不要蔥");
  await page.getByLabel("稱呼").fill(customer);
  await page.getByLabel("聯絡電話").fill("0977000003");
  await page.getByLabel("整張訂單的備註（選填）").fill("餐具不用");
  await page.getByRole("button", { name: /送出訂單/ }).click();
  await expect(page.getByText("訂單已建立")).toBeVisible();
  const { data: order } = await admin.from("orders").select("id,note,order_items(quantity,note)").eq("customer_name", customer).single();
  expect(order!.note).toBe("餐具不用");
  expect(order!.order_items.map(item => [item.quantity, item.note]).sort()).toEqual([[1, ""], [1, "不要蔥"]]);
  const devices = async () => (await admin.from("order_ready_subscriptions").select("endpoint").eq("order_id", order!.id)).data;

  await page.getByRole("link", { name: /查看訂單進度/ }).click();
  await expect(page.locator(".tracking-item-note")).toHaveText("備註：不要蔥");
  const notice = page.getByRole("region", { name: "餐點好了通知我" });
  await phoneScreenshot(page, "customer-ready-notice");
  await notice.getByRole("button", { name: "開啟通知" }).click();
  await expect(notice).toContainText("已開啟取餐通知");
  expect(await devices()).toHaveLength(1);
  await notice.getByRole("button", { name: "不用通知了" }).click();
  await expect(notice.getByRole("button", { name: "開啟通知" })).toBeVisible();
  expect(await devices()).toHaveLength(0);
  await notice.getByRole("button", { name: "開啟通知" }).click();
  await expect(notice).toContainText("已開啟取餐通知");
  await page.reload();
  await expect(notice).toContainText("已開啟取餐通知");

  // Only the holder of the link may ask, and only for a real push service.
  const trackingUrl = page.url();
  const api = "/api/orders/" + trackingUrl.split("/order/")[1] + "/ready-notice";
  expect((await page.request.get("/api/orders/" + "0".repeat(64) + "/ready-notice")).status()).toBe(404);
  expect((await page.request.post(api, { data: { endpoint: "https://example.test/x", keys: { p256dh: "a", auth: "b" } } })).status()).toBe(400);

  // An iPhone is told to add the page to its home screen first.
  const phone = await browser.newContext({ userAgent: iphone });
  const onPhone = await phone.newPage();
  await onPhone.addInitScript(() => { delete (window as { PushManager?: unknown }).PushManager; });
  await onPhone.goto(trackingUrl);
  await expect(onPhone.getByRole("region", { name: "餐點好了通知我" })).toContainText("加入主畫面");
  await expect(onPhone.locator('link[rel="manifest"]')).toHaveAttribute("href", "/order.webmanifest");
  await phoneScreenshot(onPhone, "customer-ready-notice-iphone");
  await phone.close();

  const shop = await browser.newContext();
  const kitchen = await shop.newPage();
  await kitchen.goto("/merchant/login");
  await kitchen.getByLabel("電子郵件").fill(email);
  await kitchen.getByLabel("密碼").fill(password);
  await kitchen.getByRole("button", { name: "登入管理後台" }).click();
  const card = kitchen.locator(".merchant-order-card").filter({ hasText: customer });
  await expect(card.locator(".order-item-note")).toHaveText("備註：不要蔥");
  await expect(card.locator(".merchant-order-note")).toContainText("餐具不用");
  await phoneScreenshot(kitchen, "store-order-item-notes");
  await card.getByRole("button", { name: "接受訂單" }).click();
  await card.getByRole("button", { name: "開始製作" }).click();
  expect(await devices()).toHaveLength(1);
  await card.getByRole("button", { name: "通知取餐" }).click();
  await expect(kitchen.locator(".merchant-orders-notice")).toContainText("手機通知沒有送成功");
  await expect(card.locator(".order-status")).toHaveText("可取餐");
  expect(await devices()).toHaveLength(0);
  await shop.close();

  // Asking as a customer never signs the device up for a store's new orders.
  await page.goto("/merchant/login");
  await page.getByLabel("電子郵件").fill(email);
  await page.getByLabel("密碼").fill(password);
  await page.getByRole("button", { name: "登入管理後台" }).click();
  await expect(page.getByRole("button", { name: "開啟手機推播" })).toBeVisible();
  const storeDevices = async () => (await admin.from("push_subscriptions").select("user_id").like("endpoint", "%/e2e-nobody")).data;
  expect(await storeDevices()).toHaveLength(0);
  // Signing out ends it on this device, also when someone else had turned it on here.
  await page.getByRole("button", { name: "開啟手機推播" }).click();
  await expect(page.getByRole("button", { name: "關閉這台裝置的推播" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "關閉這台裝置的推播" })).toBeVisible();
  const { data: other } = await admin.auth.admin.createUser({ email: "e2e-push-other@haoshiguang.test", email_confirm: true });
  otherUserId = other.user!.id;
  expect((await admin.from("push_subscriptions").update({ user_id: otherUserId }).like("endpoint", "%/e2e-nobody")).error).toBeNull();
  await page.getByRole("button", { name: "登出" }).click();
  await expect(page).toHaveURL(/\/merchant\/login$/);
  expect(await storeDevices()).toHaveLength(0);
  expect(await page.evaluate(() => localStorage.getItem("e2e_push"))).toBeNull();
  await page.goto(trackingUrl);

  // Too late to ask now; the page itself shows the food is ready.
  const late = await page.request.post(api, { data: { endpoint: "https://fcm.googleapis.com/fcm/send/late", keys: { p256dh: "a", auth: "b" } } });
  expect(late.status()).toBe(409);
  expect(await devices()).toHaveLength(0);
  await page.reload();
  await expect(page.locator(".tracking-status")).toContainText("餐點已備妥");
  await expect(notice).toHaveCount(0);

  // Ordering again brings the note back.
  await page.getByRole("link", { name: "回到老張麵店的菜單" }).click();
  const again = page.getByRole("region", { name: "再點一次" });
  await expect(again).toContainText("白飯 ×1、白飯 ×1（不要蔥）");
  await again.getByRole("button", { name: "再點一次" }).click();
  await expect(lines.nth(1).getByLabel("白飯的備註")).toHaveValue("不要蔥");
});
