import { test, expect } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function taipeiDate(offsetDays = 0) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(Date.now() + offsetDays * 86_400_000));
  const value = (type: string) => parts.find(part => part.type === type)?.value || "";
  return value("year") + "-" + value("month") + "-" + value("day");
}

type Cleanup = { dishId: string; tenantId: string; settings: Record<string, unknown> } | null;
let cleanup: Cleanup = null;

// Restore even when the test times out, so storefront-checkout.spec.ts never
// starts with 海鮮湯麵 still marked sold out.
test.afterEach(async () => {
  if (!cleanup) return;
  const { dishId, tenantId, settings } = cleanup;
  cleanup = null;
  expect((await admin.from("products").update({ sold_out_on: null }).eq("id", dishId)).error).toBeNull();
  expect((await admin.from("store_settings").update(settings).eq("tenant_id", tenantId)).error).toBeNull();
});

test("今日售完的菜留在菜單上但不能加入，昨天的標記不影響今天", async ({ page }) => {
  const { data: tenant } = await admin.from("tenants").select("id").eq("slug", "laozhang").single();
  expect(tenant).not.toBeNull();
  const { data: dish } = await admin.from("products").select("id")
    .eq("tenant_id", tenant!.id).eq("name", "海鮮湯麵").single();
  expect(dish).not.toBeNull();
  const { data: originalSettings } = await admin.from("store_settings")
    .select("is_accepting_orders,weekly_hours,closed_dates").eq("tenant_id", tenant!.id).single();
  expect(originalSettings).not.toBeNull();
  cleanup = { dishId: dish!.id, tenantId: tenant!.id, settings: originalSettings! };

  {
    // Keep the store open for this test regardless of the clock.
    expect((await admin.from("store_settings")
      .update({ is_accepting_orders: true, weekly_hours: {}, closed_dates: [] })
      .eq("tenant_id", tenant!.id)).error).toBeNull();

    expect((await admin.from("products").update({ sold_out_on: taipeiDate() }).eq("id", dish!.id)).error).toBeNull();
    await page.goto("/store/laozhang");
    await page.getByRole("button", { name: "湯麵類", exact: true }).click();
    const card = page.locator(".menu-card", { hasText: "海鮮湯麵" });
    await expect(card).toHaveCount(1);
    await expect(card.getByText("今日售完")).toBeVisible();
    await expect(page.getByRole("button", { name: "加入海鮮湯麵" })).toHaveCount(0);

    expect((await admin.from("products").update({ sold_out_on: taipeiDate(-1) }).eq("id", dish!.id)).error).toBeNull();
    await page.reload();
    await page.getByRole("button", { name: "湯麵類", exact: true }).click();
    await expect(page.getByRole("button", { name: "加入海鮮湯麵" })).toBeVisible();
  }
});
