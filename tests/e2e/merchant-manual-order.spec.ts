import { test, expect } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { phoneScreenshot } from "./phone-screenshot";

const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const email = "e2e-owner@haoshiguang.test";
const password = "LocalOnly-E2E-Password-2026!";
const names = ["E2E 電話王小姐", "E2E 別家店"];

let restore: { tenantId: string; settings: Record<string, unknown> } | null = null;
let groupId = "";
let otherTenantId = "";
const createdIds: string[] = [];

test.afterEach(async () => {
  if (createdIds.length) expect((await admin.from("orders").delete().in("id", createdIds)).error).toBeNull();
  createdIds.length = 0;
  expect((await admin.from("orders").delete().in("customer_name", names)).error).toBeNull();
  if (groupId) expect((await admin.from("modifier_groups").delete().eq("id", groupId)).error).toBeNull();
  if (otherTenantId) expect((await admin.from("tenants").delete().eq("id", otherTenantId)).error).toBeNull();
  if (restore) expect((await admin.from("store_settings").update(restore.settings).eq("tenant_id", restore.tenantId)).error).toBeNull();
  groupId = ""; otherTenantId = ""; restore = null;
});

test("店家輸入電話訂單：暫停接單時也能加、直接已接單、算進統計，且只能加自己店", async ({ page }) => {
  test.setTimeout(90_000);
  const { data: tenant } = await admin.from("tenants").select("id").eq("slug", "laozhang").single();
  const { data: settings } = await admin.from("store_settings").select("is_accepting_orders").eq("tenant_id", tenant!.id).single();
  restore = { tenantId: tenant!.id, settings: settings! };
  expect((await admin.from("store_settings").update({ is_accepting_orders: false }).eq("tenant_id", tenant!.id)).error).toBeNull();
  const dish = async (name: string) => (await admin.from("products").select("id,price").eq("tenant_id", tenant!.id).eq("name", name).single()).data!;
  const rice = await dish("白飯");
  const soup = await dish("貢丸湯");

  // One dish with a required option that costs extra.
  const { data: group, error: groupError } = await admin.from("modifier_groups").insert({
    tenant_id: tenant!.id, name: "E2E 份量", selection_type: "single", is_required: true, min_selections: 1, max_selections: 1,
  }).select("id").single();
  expect(groupError).toBeNull();
  groupId = group!.id;
  expect((await admin.from("modifier_options").insert({ tenant_id: tenant!.id, group_id: groupId, name: "大碗", price_delta: 15 })).error).toBeNull();
  expect((await admin.from("product_modifier_groups").insert({ tenant_id: tenant!.id, product_id: soup.id, group_id: groupId })).error).toBeNull();

  expect((await page.request.post("/api/merchant/orders/manual", { data: {} })).status()).toBe(401);
  await page.goto("/merchant/login");
  await page.getByLabel("電子郵件").fill(email);
  await page.getByLabel("密碼").fill(password);
  await page.getByRole("button", { name: "登入管理後台" }).click();
  await expect(page).toHaveURL(/\/merchant\/orders$/);
  const stats = async () => (await (await page.request.get("/api/merchant/stats?tenantId=" + tenant!.id)).json()).summary as {
    orderCount: number; revenue: number; storeOrderCount: number; storeOrderAmount: number;
  };
  const before = await stats();

  await page.getByRole("link", { name: "＋ 店內加單" }).click();
  await expect(page).toHaveURL(/\/merchant\/orders\/new$/);
  await page.getByRole("button", { name: "飯類", exact: true }).click();
  await page.getByRole("button", { name: "加入白飯" }).click();
  await page.getByRole("button", { name: "加入白飯" }).click();
  await page.getByRole("button", { name: "湯類", exact: true }).click();
  await page.getByRole("button", { name: "加入貢丸湯" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("button", { name: "加入訂單" })).toBeDisabled();
  await dialog.getByText("大碗").click();
  await dialog.getByRole("button", { name: "加入訂單" }).click();
  await page.getByRole("button", { name: "電話點餐" }).click();
  await page.getByLabel("貢丸湯的備註").fill("不要芹菜");
  await page.getByLabel("稱呼（選填）").fill(names[0]);
  await page.getByLabel("已經收款").check();
  const total = rice.price * 2 + soup.price + 15;
  await expect(page.locator(".new-order-total strong")).toHaveText("NT$" + total);
  await phoneScreenshot(page, "store-add-order");

  // The first answer is lost: repeating it must not add a second order.
  await page.route("**/api/merchant/orders/manual", async route => { await route.fetch(); await route.abort(); }, { times: 1 });
  await page.getByRole("button", { name: "送出加單" }).click();
  await expect(page.locator(".new-order-unconfirmed")).toBeVisible();
  await expect(page.getByLabel("稱呼（選填）")).toBeDisabled();
  await page.getByRole("button", { name: "再確認一次" }).click();
  await expect(page.locator(".new-order-created")).toContainText("NT$" + total);
  const { data: stored } = await admin.from("orders").select("id,source,status,payment_status,total,customer_phone")
    .eq("tenant_id", tenant!.id).eq("customer_name", names[0]);
  expect(stored).toHaveLength(1);
  expect(stored![0]).toMatchObject({ source: "phone", status: "accepted", payment_status: "paid", total, customer_phone: "" });

  // A walk-in customer who already has the food; no name needed.
  await page.getByRole("button", { name: "飯類", exact: true }).click();
  await page.getByRole("button", { name: "加入白飯" }).click();
  await page.getByRole("button", { name: "現場點餐" }).click();
  await page.getByLabel(/餐點已經給客人/).check();
  await page.getByRole("button", { name: "送出加單" }).click();
  await expect(page.locator(".new-order-created")).toContainText("NT$" + rice.price);
  const { data: walkIn } = await admin.from("orders").select("id,status,customer_name").eq("tenant_id", tenant!.id).eq("source", "walk_in");
  expect(walkIn).toHaveLength(1);
  createdIds.push(walkIn![0].id);
  expect(walkIn![0]).toMatchObject({ status: "completed", customer_name: "現場點餐" });

  const after = await stats();
  expect(after.orderCount - before.orderCount).toBe(2);
  expect(after.revenue - before.revenue).toBe(total + rice.price);
  expect(after.storeOrderCount - before.storeOrderCount).toBe(2);
  expect(after.storeOrderAmount - before.storeOrderAmount).toBe(total + rice.price);

  await page.getByRole("link", { name: "回訂單管理" }).first().click();
  const card = page.locator(".merchant-order-card").filter({ hasText: names[0] });
  await expect(card.locator(".order-source")).toHaveText("電話");
  await expect(card.locator(".order-status")).toHaveText("已接單");
  await expect(card.locator(".order-item-note")).toHaveText("備註：不要芹菜");
  await expect(card.locator('a[href^="tel:"]')).toHaveCount(0);
  await expect(card.getByRole("button", { name: "開始製作" })).toBeVisible();
  await phoneScreenshot(page, "store-orders");

  // A typing mistake can be voided even though it was completed, and leaves the totals.
  page.once("dialog", dialog => void dialog.accept());
  await page.locator(".merchant-order-card").filter({ hasText: "現場點餐" }).getByRole("button", { name: "作廢" }).click();
  await expect(page.locator(".merchant-order-card").filter({ hasText: "現場點餐" }).locator(".order-status")).toHaveText("已取消");
  expect((await stats()).revenue - before.revenue).toBe(total);

  await page.goto("/merchant/stats");
  await expect(page.getByTestId("stats-sources")).toContainText("店內加單");
  await phoneScreenshot(page, "store-stats");

  // Another store is out of reach, whatever the request says.
  const { data: other } = await admin.from("tenants").insert({ name: names[1], slug: "manual-isolation" }).select("id").single();
  otherTenantId = other!.id;
  const attempt = (tenantId: string) => page.request.post("/api/merchant/orders/manual", {
    headers: { "Idempotency-Key": "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1" },
    data: {
      tenantId, source: "phone", fulfillment: "takeaway", customerName: names[1], isPaid: false, isCompleted: false,
      items: [{ productId: rice.id, quantity: 1 }],
    },
  });
  expect((await attempt(otherTenantId)).status()).toBe(403);
  // A member still cannot put this store's dish on another store's order.
  const { data: member } = await admin.from("memberships").select("user_id").eq("tenant_id", tenant!.id).eq("role", "owner").limit(1).single();
  expect((await admin.from("memberships").insert({ tenant_id: otherTenantId, user_id: member!.user_id, role: "staff" })).error).toBeNull();
  const foreignDish = await attempt(otherTenantId);
  expect(foreignDish.status()).toBe(409);
  expect((await foreignDish.json()).error).toContain("停售");
});
