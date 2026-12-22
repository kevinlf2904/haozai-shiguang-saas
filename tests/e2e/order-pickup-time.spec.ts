import { test, expect } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const customers = { scheduled: "E2E 指定取餐時間", asap: "E2E 盡快取餐" };
const taipeiHour = () => Number(new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Taipei", hour: "2-digit", hourCycle: "h23",
}).format(new Date()));

let restore: { tenantId: string; settings: Record<string, unknown> } | null = null;

test.afterEach(async () => {
  if (!restore) return;
  const { tenantId, settings } = restore;
  restore = null;
  expect((await admin.from("orders").delete().eq("tenant_id", tenantId)
    .in("customer_name", Object.values(customers))).error).toBeNull();
  expect((await admin.from("store_settings").update(settings).eq("tenant_id", tenantId)).error).toBeNull();
  expect((await admin.from("products").update({ is_available: true }).eq("tenant_id", tenantId).eq("name", "白飯")).error).toBeNull();
});

test("外帶顧客選取餐時間 → 資料庫再檢查 → 查詢頁與接單頁顯示、依出餐順序排列", async ({ page, request }) => {
  test.setTimeout(90_000);
  test.skip(taipeiHour() >= 22, "台北時間 22 點後當天剩下的取餐時間不足以測試");

  const { data: tenant } = await admin.from("tenants").select("id").eq("slug", "laozhang").single();
  expect(tenant).not.toBeNull();
  const { data: settings } = await admin.from("store_settings")
    .select("is_accepting_orders,prep_time_minutes,weekly_hours,closed_dates,pickup_interval_minutes")
    .eq("tenant_id", tenant!.id).single();
  expect(settings).not.toBeNull();
  restore = { tenantId: tenant!.id, settings: settings! };
  // Open all day, so the test does not depend on the clock.
  expect((await admin.from("store_settings").update({
    is_accepting_orders: true, prep_time_minutes: 20, weekly_hours: {}, closed_dates: [], pickup_interval_minutes: 15,
  }).eq("tenant_id", tenant!.id)).error).toBeNull();

  // A time that cannot be met is refused by the server, whatever the browser sends.
  const { data: rice } = await admin.from("products").select("id").eq("tenant_id", tenant!.id).eq("name", "白飯").single();
  const attempt = (pickupAt: unknown, key: string) => request.post("/api/orders", {
    headers: { "Idempotency-Key": key },
    data: {
      storeSlug: "laozhang", customerName: customers.scheduled, customerPhone: "0966000001", fulfillment: "takeaway",
      pickupAt, items: [{ productId: rice!.id, quantity: 1 }],
    },
  });
  const past = await attempt("2026-01-05T12:00:00+08:00", "dddddddd-dddd-4ddd-8ddd-ddddddddddd1");
  expect(past.status()).toBe(409);
  expect((await past.json()).error).toContain("取餐時間");
  expect((await attempt("12:00", "dddddddd-dddd-4ddd-8ddd-ddddddddddd2")).status()).toBe(400);
  expect((await attempt("2026-02-30T12:00:00+08:00", "dddddddd-dddd-4ddd-8ddd-ddddddddddd4")).status()).toBe(400);

  await page.goto("/store/laozhang");
  await page.getByRole("button", { name: "飯類", exact: true }).click();
  await page.getByRole("button", { name: "加入白飯" }).click();
  const picker = page.getByLabel("取餐時間");
  await expect(picker).toHaveValue("");
  await expect(picker.locator("option").first()).toHaveText("盡快（約 20 分鐘）");
  // Dine-in has no pickup time.
  await page.getByRole("button", { name: "內用", exact: true }).click();
  await expect(picker).toHaveCount(0);
  await page.getByRole("button", { name: "外帶", exact: true }).click();

  // The last offered time is far enough ahead to sort after a later 盡快 order.
  const chosen = picker.locator("option").last();
  const chosenLabel = (await chosen.textContent())!;
  expect(chosenLabel).toMatch(/^\d{2}:\d{2}$/);
  await picker.selectOption({ label: chosenLabel });
  await page.getByLabel("稱呼").fill(customers.scheduled);
  await page.getByLabel("聯絡電話").fill("0966000001");
  // The server creates the order but the answer is lost: the page locks the form
  // and repeats the same request, which returns that order instead of a second one.
  const countOrders = async () => (await admin.from("orders").select("id", { count: "exact", head: true })
    .eq("tenant_id", tenant!.id).eq("customer_name", customers.scheduled)).count;
  let lostStatus = 0;
  await page.route("**/api/orders", async route => {
    lostStatus = (await route.fetch()).status();
    await route.abort();
  }, { times: 1 });
  await page.getByRole("button", { name: /送出訂單/ }).click();
  await expect(page.locator(".checkout-retry")).toBeVisible();
  expect(lostStatus).toBe(201);
  expect(await countOrders()).toBe(1);
  await expect(picker).toBeDisabled();
  // Even if the dish leaves the menu meanwhile, the repeat is not changed by it.
  expect((await admin.from("products").update({ is_available: false }).eq("id", rice!.id)).error).toBeNull();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator(".cart-line")).toHaveCount(0);
  await page.getByRole("button", { name: /確認這筆訂單/ }).click();
  await expect(page.getByText("訂單已建立")).toBeVisible();
  await expect(page.locator(".checkout-retry")).toHaveCount(0);
  expect(await countOrders()).toBe(1);
  expect((await admin.from("products").update({ is_available: true }).eq("id", rice!.id)).error).toBeNull();
  await expect(page.locator(".checkout-pickup")).toHaveText("取餐時間 " + chosenLabel);

  await page.getByRole("link", { name: /查看訂單進度/ }).click();
  await expect(page.locator(".tracking-details div", { hasText: "取餐時間" })).toContainText(chosenLabel);

  // An order placed later, but wanted as soon as possible.
  const asap = await request.post("/api/orders", {
    headers: { "Idempotency-Key": "dddddddd-dddd-4ddd-8ddd-ddddddddddd3" },
    data: {
      storeSlug: "laozhang", customerName: customers.asap, customerPhone: "0966000002", fulfillment: "takeaway",
      items: [{ productId: rice!.id, quantity: 1 }],
    },
  });
  expect(asap.status()).toBe(201);
  const { data: scheduledRow } = await admin.from("orders").select("due_at")
    .eq("tenant_id", tenant!.id).eq("customer_name", customers.scheduled).single();
  const { data: asapRow } = await admin.from("orders").select("requested_pickup_at,due_at")
    .eq("tenant_id", tenant!.id).eq("customer_name", customers.asap).single();
  expect(asapRow!.requested_pickup_at).toBeNull();
  expect(Date.parse(asapRow!.due_at)).toBeLessThan(Date.parse(scheduledRow!.due_at));

  await page.goto("/merchant/login");
  await page.getByLabel("電子郵件").fill("e2e-owner@haoshiguang.test");
  await page.getByLabel("密碼").fill("LocalOnly-E2E-Password-2026!");
  await page.getByRole("button", { name: "登入管理後台" }).click();
  await expect(page).toHaveURL(/\/merchant\/orders$/);
  const cards = page.locator(".merchant-order-card").filter({ hasText: /E2E (指定取餐時間|盡快取餐)/ });
  await expect(cards).toHaveCount(2);
  await expect(cards.filter({ hasText: customers.scheduled }).locator(".merchant-order-due")).toHaveText("取餐時間 " + chosenLabel);
  await expect(cards.filter({ hasText: customers.asap }).locator(".merchant-order-due")).toContainText("盡快（約");

  // Newest first by default; the kitchen order is remembered after a reload.
  await expect(cards.first()).toContainText(customers.asap);
  const { error: laterError } = await admin.from("orders")
    .update({ due_at: new Date(Date.parse(scheduledRow!.due_at) + 3_600_000).toISOString() })
    .eq("tenant_id", tenant!.id).eq("customer_name", customers.asap);
  expect(laterError).toBeNull();
  await page.getByRole("button", { name: "依出餐順序排列" }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: /目前依出餐順序/ })).toBeVisible();
  await expect(cards.first()).toContainText(customers.scheduled);

  // The owner can turn the choice off, and customers no longer see it.
  await page.goto("/merchant/settings");
  const interval = page.getByLabel("外帶取餐時間");
  await expect(interval).toHaveValue("15");
  await interval.selectOption({ label: "不開放客人選時間" });
  await page.getByRole("button", { name: "儲存營業設定" }).click();
  await expect(page.getByText("營業設定已儲存")).toBeVisible();
  await expect(interval).toHaveValue("");
  const { data: off } = await admin.from("store_settings").select("pickup_interval_minutes").eq("tenant_id", tenant!.id).single();
  expect(off!.pickup_interval_minutes).toBeNull();
  await page.goto("/store/laozhang");
  await expect(page.getByText(/線上接單中/)).toBeVisible();
  await expect(page.getByLabel("取餐時間")).toHaveCount(0);
});
