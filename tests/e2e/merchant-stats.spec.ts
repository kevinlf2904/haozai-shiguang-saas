import { test, expect } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { phoneScreenshot } from "./phone-screenshot";

const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const email = "e2e-owner@haoshiguang.test";
const password = "LocalOnly-E2E-Password-2026!";
// A past day no other spec writes to, so totals stay exact.
const DAY = "2026-01-05";

type Line = { name: string; quantity: number; lineTotal: number };
const createdOrders: string[] = [];
let otherTenantId = "";

async function addOrder(tenantId: string, createdAt: string, status: string, paymentStatus: string, lines: Line[]) {
  const total = lines.reduce((sum, line) => sum + line.lineTotal, 0);
  const { data: order, error } = await admin.from("orders").insert({
    tenant_id: tenantId, customer_name: "統計測試", customer_phone: "0922000000", fulfillment: "takeaway",
    status, payment_status: paymentStatus, subtotal: total, total, created_at: createdAt,
  }).select("id").single();
  expect(error).toBeNull();
  createdOrders.push(order!.id);
  const { error: itemError } = await admin.from("order_items").insert(lines.map(line => ({
    order_id: order!.id, tenant_id: tenantId, product_name: line.name,
    unit_price: line.lineTotal / line.quantity, quantity: line.quantity, line_total: line.lineTotal,
  })));
  expect(itemError).toBeNull();
}

test.afterEach(async () => {
  if (createdOrders.length) expect((await admin.from("orders").delete().in("id", createdOrders)).error).toBeNull();
  createdOrders.length = 0;
  if (otherTenantId) expect((await admin.from("tenants").delete().eq("id", otherTenantId)).error).toBeNull();
  otherTenantId = "";
});

test("負責人看到當日單數、營業額與熱賣菜色，且只算自己店的訂單", async ({ page }) => {
  const { data: tenant } = await admin.from("tenants").select("id").eq("slug", "laozhang").single();
  const { data: member } = await admin.from("memberships").select("user_id").eq("tenant_id", tenant!.id).eq("role", "owner").limit(1).single();
  const { data: other, error: otherError } = await admin.from("tenants")
    .insert({ name: "統計隔離測試店", slug: "stats-isolation" }).select("id").single();
  expect(otherError).toBeNull();
  otherTenantId = other!.id;

  await addOrder(tenant!.id, `${DAY}T00:00:00+08:00`, "completed", "paid", [{ name: "海鮮湯麵", quantity: 1, lineTotal: 130 }]);
  await addOrder(tenant!.id, `${DAY}T23:59:59+08:00`, "accepted", "unpaid", [{ name: "燙青菜", quantity: 3, lineTotal: 120 }]);
  await addOrder(tenant!.id, `${DAY}T12:00:00+08:00`, "pending", "unpaid", [{ name: "白飯", quantity: 9, lineTotal: 90 }]);
  await addOrder(tenant!.id, `${DAY}T12:05:00+08:00`, "cancelled", "paid", [{ name: "白飯", quantity: 9, lineTotal: 90 }]);
  // The next Taipei day and another store must not leak in.
  await addOrder(tenant!.id, "2026-01-06T00:00:00+08:00", "completed", "paid", [{ name: "粉肝", quantity: 5, lineTotal: 500 }]);
  await addOrder(otherTenantId, `${DAY}T12:00:00+08:00`, "completed", "paid", [{ name: "別家的菜", quantity: 7, lineTotal: 7000 }]);

  for (const path of ["", "/export"]) expect((await page.request.get("/api/merchant/stats" + path)).status()).toBe(401);

  await page.goto("/merchant/login");
  await page.getByLabel("電子郵件").fill(email);
  await page.getByLabel("密碼").fill(password);
  await page.getByRole("button", { name: "登入管理後台" }).click();
  await expect(page).toHaveURL(/\/merchant\/orders$/);
  await page.getByRole("link", { name: "營業統計" }).click();
  await expect(page).toHaveURL(/\/merchant\/stats$/);
  await expect(page.locator(".stats-day")).toContainText("今天");

  await page.getByLabel("統計日期").fill(DAY);
  await expect(page.locator(".stats-day")).toContainText("1月5日");
  await expect(page.getByTestId("stats-order-count")).toHaveText("2 筆");
  await expect(page.getByTestId("stats-revenue")).toContainText("250");
  await expect(page.getByTestId("stats-paid")).toContainText("130");
  await expect(page.getByTestId("stats-unpaid")).toContainText("120");
  await expect(page.locator(".stats-excluded")).toContainText("1 筆待接單");
  await expect(page.locator(".stats-excluded")).toContainText("已取消 1 筆");
  const dishes = page.locator(".stats-dishes li");
  await expect(dishes).toHaveCount(2);
  await expect(dishes.nth(0)).toContainText("燙青菜");
  await expect(dishes.nth(0)).toContainText("3 份");
  await expect(dishes.nth(1)).toContainText("海鮮湯麵");
  await expect(page.getByText("別家的菜")).toHaveCount(0);

  await page.getByRole("button", { name: "後一天" }).click();
  await expect(page.locator(".stats-day")).toContainText("1月6日");
  await expect(page.getByTestId("stats-revenue")).toContainText("500");
  await page.getByRole("button", { name: "回到今天" }).click();
  await expect(page.locator(".stats-day")).toContainText("今天");

  // The download for that month shows the same numbers as the page.
  const exportOf = (query: string) => page.request.get("/api/merchant/stats/export?" + query);
  const daily = await (await exportOf(`tenantId=${tenant!.id}&month=2026-01&kind=daily`)).body();
  expect(daily.subarray(0, 3).toString("hex")).toBe("efbbbf");
  expect(daily.toString()).toContain("\r\n2026-01-05,一,2,250,130,120,1,2,250,0,0,1,90,1,90\r\n2026-01-06,二,1,500,500,");
  const listed = await (await exportOf(`tenantId=${tenant!.id}&month=2026-01&kind=orders`)).text();
  expect(listed).toContain("燙青菜 ×3");
  for (const secret of ["統計測試", "0922000000", "別家的菜"]) expect(listed).not.toContain(secret);
  await page.getByLabel("內容").selectOption("dishes");
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "下載", exact: true }).click();
  expect((await downloading).suggestedFilename()).toMatch(/^老張麵店_菜色銷量_20\d\d-\d\d.*\.csv$/);
  await phoneScreenshot(page, "store-stats-download");

  // The sales summary and the QR Code page link to each other.
  await page.getByRole("link", { name: "點餐 QR Code" }).click();
  await expect(page).toHaveURL(/\/merchant\/qr$/);
  await page.getByRole("link", { name: "營業統計" }).click();
  await expect(page).toHaveURL(/\/merchant\/stats$/);

  // Shared cookies: page.request is signed in as the owner now.
  const statusOf = async (query: string) => (await page.request.get("/api/merchant/stats?" + query)).status();
  expect(await statusOf(`tenantId=${otherTenantId}&date=${DAY}`)).toBe(403);
  // Staff of a store can work its orders but not open the sales summary.
  expect((await admin.from("memberships").insert({ tenant_id: otherTenantId, user_id: member!.user_id, role: "staff" })).error).toBeNull();
  expect(await statusOf(`tenantId=${otherTenantId}&date=${DAY}`)).toBe(403);
  const exportStatus = async (query: string) => (await exportOf(query)).status();
  expect(await exportStatus(`tenantId=${otherTenantId}&month=2026-01&kind=daily`)).toBe(403);
  expect(await exportStatus(`tenantId=${tenant!.id}&month=2026-13&kind=daily`)).toBe(400);
  expect(await exportStatus(`tenantId=${tenant!.id}&month=2099-01&kind=daily`)).toBe(400);
  expect(await exportStatus(`tenantId=${tenant!.id}&month=2026-01&kind=customers`)).toBe(400);
  expect(await statusOf(`tenantId=${tenant!.id}&date=2026-02-30`)).toBe(400);
  expect(await statusOf(`tenantId=${tenant!.id}&date=2099-01-01`)).toBe(400);
});
