import { test, expect, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { phoneScreenshot } from "./phone-screenshot";

const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const customer = "E2E 購物車保留";
const phone = "0977000001";
// A number may only order a few times in ten minutes, so this file uses two.
const secondPhone = "0977000002";

let restore: { tenantId: string; settings: Record<string, unknown>; dishes: { id: string; price: number }[] } | null = null;

test.beforeEach(async () => {
  const { data: tenant } = await admin.from("tenants").select("id").eq("slug", "laozhang").single();
  const { data: settings } = await admin.from("store_settings")
    .select("is_accepting_orders,weekly_hours,closed_dates").eq("tenant_id", tenant!.id).single();
  const { data: dishes } = await admin.from("products").select("id,name,price").eq("tenant_id", tenant!.id)
    .in("name", ["白飯", "燙青菜", "粉肝"]);
  expect(dishes).toHaveLength(3);
  restore = { tenantId: tenant!.id, settings: settings!, dishes: dishes! };
  expect((await admin.from("store_settings").update({ is_accepting_orders: true, weekly_hours: {}, closed_dates: [] })
    .eq("tenant_id", tenant!.id)).error).toBeNull();
});

test.afterEach(async () => {
  if (!restore) return;
  const { tenantId, settings, dishes } = restore;
  restore = null;
  expect((await admin.from("orders").delete().eq("tenant_id", tenantId).eq("customer_name", customer)).error).toBeNull();
  expect((await admin.from("store_settings").update(settings).eq("tenant_id", tenantId)).error).toBeNull();
  for (const dish of dishes) {
    expect((await admin.from("products").update({ price: dish.price, is_available: true, sold_out_on: null }).eq("id", dish.id)).error).toBeNull();
  }
});

const change = async (name: string, values: Record<string, unknown>) => {
  const { data, error } = await admin.from("products").update(values)
    .eq("tenant_id", restore!.tenantId).eq("name", name).select("id");
  expect(error).toBeNull();
  expect(data).toHaveLength(1);
};
const add = async (page: Page, category: string, dish: string) => {
  await page.getByRole("button", { name: category, exact: true }).click();
  await page.getByRole("button", { name: "加入" + dish }).click();
};
const storedText = (page: Page) => page.evaluate(() => Object.values({ ...localStorage, ...sessionStorage }).join("\n"));
const taipeiToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" }).format(new Date());

test("重新整理後購物車還在；送出後可以再點一次，下架、售完、改價都會說明", async ({ page }) => {
  await page.goto("/store/laozhang");
  await add(page, "飯類", "白飯");
  await add(page, "小菜", "燙青菜");
  await page.getByRole("button", { name: "增加燙青菜" }).click();
  await add(page, "小菜", "粉肝");
  await page.getByLabel("稱呼").fill(customer);
  await page.getByLabel("聯絡電話").fill(phone);
  await page.getByLabel("備註（選填）").fill("不要讓瀏覽器記住這句");

  await page.reload();
  const lines = page.locator(".cart-line");
  await expect(lines).toHaveCount(3);
  await expect(lines.filter({ hasText: "燙青菜" }).locator("b")).toHaveText("2");
  await expect(page.locator(".cart-total strong")).toHaveText("NT$160");
  await expect(page.locator(".cart-notice")).toHaveCount(0);
  // What the customer typed is not kept, on screen or in storage.
  await expect(page.getByLabel("稱呼")).toHaveValue("");
  const kept = await storedText(page);
  for (const secret of [customer, phone, "不要讓瀏覽器記住這句"]) expect(kept).not.toContain(secret);

  // The menu changes while the page is closed: new price, one dish gone.
  await change("白飯", { price: 25 });
  await change("粉肝", { is_available: false });
  await page.reload();
  await expect(lines).toHaveCount(2);
  await expect(page.locator(".cart-notice")).toContainText("「粉肝」已經沒有供應");
  await expect(page.locator(".cart-notice")).toContainText("價格有調整");
  await expect(page.locator(".cart-total strong")).toHaveText("NT$105");

  await page.getByLabel("稱呼").fill(customer);
  await page.getByLabel("聯絡電話").fill(phone);
  await page.getByRole("button", { name: /送出訂單/ }).click();
  await expect(page.getByText("訂單已建立")).toBeVisible();
  await expect(page.locator(".checkout-result span")).toHaveText("應付金額 NT$105");

  // Back later: the cart is empty and the last order can be brought back.
  await page.reload();
  const again = page.getByRole("region", { name: "再點一次" });
  await expect(again).toContainText("白飯 ×1、燙青菜 ×2");
  await expect(lines).toHaveCount(0);
  await phoneScreenshot(page, "customer-order-again");
  await again.getByRole("button", { name: "再點一次" }).click();
  await expect(again).toHaveCount(0);
  await expect(lines).toHaveCount(2);
  await expect(page.locator(".cart-total strong")).toHaveText("NT$105");
  await expect(page.locator(".cart-notice")).toHaveCount(0);

  // Emptied again, then one dish sells out and the other changes price.
  await page.getByRole("button", { name: "減少白飯" }).click();
  await page.getByRole("button", { name: "減少燙青菜" }).click();
  await page.getByRole("button", { name: "減少燙青菜" }).click();
  await change("燙青菜", { sold_out_on: taipeiToday() });
  await change("白飯", { price: 30 });
  await page.reload();
  await again.getByRole("button", { name: "再點一次" }).click();
  await expect(lines).toHaveCount(1);
  await expect(page.locator(".cart-notice")).toContainText("「燙青菜」今天已售完");
  await expect(page.locator(".cart-notice")).toContainText("價格有調整");
  await expect(page.locator(".cart-total strong")).toHaveText("NT$30");
  await phoneScreenshot(page, "customer-cart-notice");

  // The customer can remove the memory of the last order.
  await page.getByRole("button", { name: "減少白飯" }).click();
  await again.getByRole("button", { name: "清除紀錄" }).click();
  await page.reload();
  await expect(page.getByRole("heading", { name: "老張麵店" })).toBeVisible();
  await expect(again).toHaveCount(0);
});

test("送單途中重新整理：先提醒可能已成立；選有成立會清空購物車，選沒有成立才能再送", async ({ page }) => {
  // Sends the order, loses the answer and reloads the page.
  const interrupt = async () => {
    await page.getByLabel("稱呼").fill(customer);
    await page.getByLabel("聯絡電話").fill(phone);
    await page.getByRole("button", { name: /送出訂單/ }).click();
    await expect(page.locator(".checkout-retry")).toContainText("可能已經送出");
    await page.reload();
    await expect(warning).toContainText("可能已經送出");
    await expect(page.locator(".cart-line")).toHaveCount(1);
    await expect(page.getByRole("button", { name: /送出訂單/ })).toBeDisabled();
  };
  const warning = page.locator(".checkout-interrupted");
  await page.goto("/store/laozhang");
  await add(page, "飯類", "白飯");

  // This order never reached the server.
  await page.route("**/api/orders", route => route.abort(), { times: 1 });
  await interrupt();
  await phoneScreenshot(page, "customer-interrupted-order");
  await page.getByRole("button", { name: /沒有成立/ }).click();
  await expect(warning).toHaveCount(0);
  await expect(page.locator(".cart-line")).toHaveCount(1);
  await expect(page.getByRole("button", { name: /送出訂單/ })).toBeEnabled();

  // A dish that leaves the menu while the page is open must not return by itself later.
  await change("白飯", { is_available: false });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.locator(".cart-line")).toHaveCount(0);
  await change("白飯", { is_available: true });
  await page.reload();
  await expect(page.getByRole("button", { name: "飯類", exact: true })).toBeVisible();
  await expect(page.locator(".cart-line")).toHaveCount(0);
  await add(page, "飯類", "白飯");

  // This one did.
  await page.route("**/api/orders", async route => { await route.fetch(); await route.abort(); }, { times: 1 });
  await interrupt();
  // Answered while the menu is still loading: the ordered dishes must not come back.
  let showMenu = () => {};
  const menuHeld = new Promise<void>(resolve => { showMenu = resolve; });
  await page.route("**/api/store-settings*", async route => { await menuHeld; await route.continue(); }, { times: 1 });
  await page.reload();
  await page.getByRole("button", { name: /訂單有成立/ }).click();
  await expect(warning).toHaveCount(0);
  showMenu();
  await expect(page.getByRole("button", { name: "飯類", exact: true })).toBeVisible();
  await expect(page.locator(".cart-line")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "再點一次" })).toContainText("白飯 ×1");
  await page.reload();
  await expect(page.getByRole("region", { name: "再點一次" })).toBeVisible();
  await expect(page.locator(".cart-line")).toHaveCount(0);
  const { count } = await admin.from("orders").select("id", { count: "exact", head: true })
    .eq("tenant_id", restore!.tenantId).eq("customer_name", customer);
  expect(count).toBe(1);
});

test("同一支手機開兩個分頁：購物車同步，舊分頁不會蓋掉或重送", async ({ page, context }) => {
  await page.goto("/store/laozhang");
  await expect(page.getByRole("button", { name: "飯類", exact: true })).toBeVisible();
  const second = await context.newPage();
  await second.goto("/store/laozhang");
  await add(second, "飯類", "白飯");
  await expect(page.locator(".cart-line")).toHaveCount(1);
  // The older tab only refreshes its menu; the saved cart stays as it was.
  const before = await second.evaluate(() => localStorage.getItem("haoshiguang_cart:laozhang"));
  const refreshed = page.waitForResponse(response => response.url().includes("/api/store-settings"));
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await refreshed;
  await expect(page.locator(".cart-line")).toHaveCount(1);
  expect(await second.evaluate(() => localStorage.getItem("haoshiguang_cart:laozhang"))).toBe(before);

  await second.getByLabel("稱呼").fill(customer);
  await second.getByLabel("聯絡電話").fill(phone);
  await second.route("**/api/orders", route => route.abort(), { times: 1 });
  await second.getByRole("button", { name: /送出訂單/ }).click();
  await expect(second.locator(".checkout-retry")).toBeVisible();
  // The other tab must not send the same food while the result is unknown.
  await expect(page.locator(".checkout-interrupted")).toBeVisible();
  await expect(page.getByRole("button", { name: /送出訂單/ })).toBeDisabled();
  // Settled in the first tab: the second one stops asking about the old order.
  await page.getByRole("button", { name: /沒有成立/ }).click();
  await expect(second.locator(".checkout-retry")).toHaveCount(0);
  await expect(second.getByRole("button", { name: /送出訂單/ })).toBeEnabled();
  await second.getByRole("button", { name: /送出訂單/ }).click();
  await expect(second.getByText("訂單已建立")).toBeVisible();
  await expect(page.locator(".checkout-interrupted")).toHaveCount(0);
  await expect(page.locator(".cart-line")).toHaveCount(0);
});

test("送單卡住時在另一個分頁重新送出：舊分頁不會再送一筆", async ({ page, context }) => {
  await page.goto("/store/laozhang");
  await add(page, "飯類", "白飯");
  await page.getByLabel("稱呼").fill(customer);
  await page.getByLabel("聯絡電話").fill(secondPhone);
  // The request hangs, then fails without ever reaching the server.
  let drop = () => {};
  const held = new Promise<void>(resolve => { drop = resolve; });
  await page.route("**/api/orders", async route => { await held; await route.abort(); }, { times: 1 });
  await page.getByRole("button", { name: /送出訂單/ }).click();
  await expect(page.getByRole("button", { name: /正在送出/ })).toBeVisible();

  const second = await context.newPage();
  await second.goto("/store/laozhang");
  await second.getByRole("button", { name: /沒有成立/ }).click();
  await expect(second.locator(".cart-line")).toHaveCount(1);
  await second.getByLabel("稱呼").fill(customer);
  await second.getByLabel("聯絡電話").fill(secondPhone);
  await second.getByRole("button", { name: /送出訂單/ }).click();
  await expect(second.getByText("訂單已建立")).toBeVisible();

  drop();
  await expect(page.locator(".checkout-error")).toContainText("另一個分頁");
  await expect(page.getByRole("button", { name: /確認這筆訂單/ })).toHaveCount(0);
  await expect(page.locator(".cart-line")).toHaveCount(0);
  const { count } = await admin.from("orders").select("id", { count: "exact", head: true })
    .eq("tenant_id", restore!.tenantId).eq("customer_name", customer);
  expect(count).toBe(1);
});

test("瀏覽器不讓網站存資料時，仍然可以點餐", async ({ page }) => {
  await page.addInitScript(() => {
    for (const kind of ["localStorage", "sessionStorage"]) {
      Object.defineProperty(window, kind, { configurable: true, get() { throw new DOMException("blocked", "SecurityError"); } });
    }
  });
  await page.goto("/store/laozhang");
  await add(page, "飯類", "白飯");
  await page.getByLabel("稱呼").fill(customer);
  await page.getByLabel("聯絡電話").fill(phone);
  await page.getByRole("button", { name: /送出訂單/ }).click();
  await expect(page.getByText("訂單已建立")).toBeVisible();
});
