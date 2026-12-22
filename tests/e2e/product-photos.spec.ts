import { test, expect } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { phoneScreenshot } from "./phone-screenshot";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const admin = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
const anonymous = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
const email = "e2e-owner@haoshiguang.test";
const password = "LocalOnly-E2E-Password-2026!";

const tinyJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0xff, 0xd9]);

let cleanup: { dishId: string; folder: string; otherTenantId?: string } | null = null;

test.afterEach(async () => {
  if (!cleanup) return;
  const { dishId, folder, otherTenantId } = cleanup;
  cleanup = null;
  expect((await admin.from("products").update({ photo_path: null }).eq("id", dishId)).error).toBeNull();
  const { data: files } = await admin.storage.from("product-photos").list(folder);
  if (files?.length) await admin.storage.from("product-photos").remove(files.map(file => folder + "/" + file.name));
  if (otherTenantId) expect((await admin.from("tenants").delete().eq("id", otherTenantId)).error).toBeNull();
});

test("店家上傳照片 → 自動縮小成 JPEG → 顧客菜單看得到；更換與移除會刪掉舊檔", async ({ page }) => {
  test.setTimeout(90_000);
  const { data: tenant } = await admin.from("tenants").select("id").eq("slug", "laozhang").single();
  const { data: dish } = await admin.from("products").select("id").eq("tenant_id", tenant!.id).eq("name", "海鮮湯麵").single();
  const folder = tenant!.id + "/" + dish!.id;
  cleanup = { dishId: dish!.id, folder };
  const bucket = admin.storage.from("product-photos");
  const files = async () => (await bucket.list(folder)).data || [];

  await page.goto("/merchant/login");
  await page.getByLabel("電子郵件").fill(email);
  await page.getByLabel("密碼").fill(password);
  await page.getByRole("button", { name: "登入管理後台" }).click();
  await expect(page).toHaveURL(/\/merchant\/orders$/);
  await page.goto("/merchant/products");

  // A large PNG, drawn in the browser so no picture has to be kept in the repository.
  const png = Buffer.from(await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 2400; canvas.height = 1600;
    const context = canvas.getContext("2d")!;
    const gradient = context.createRadialGradient(1200, 800, 100, 1200, 800, 1100);
    gradient.addColorStop(0, "#f6c453"); gradient.addColorStop(0.55, "#c2410c"); gradient.addColorStop(1, "#3b1d0f");
    context.fillStyle = gradient; context.fillRect(0, 0, 2400, 1600);
    return canvas.toDataURL("image/png").split(",")[1];
  }), "base64");
  await page.getByLabel("加入海鮮湯麵的照片").setInputFiles({ name: "IMG_0001.png", mimeType: "image/png", buffer: png });
  await expect(page.locator(".merchant-products-notice")).toContainText("「海鮮湯麵」的照片已更新");
  await expect(page.getByAltText("海鮮湯麵的照片")).toBeVisible();
  await page.getByAltText("海鮮湯麵的照片").scrollIntoViewIfNeeded();
  await phoneScreenshot(page, "store-products");
  const [first] = await files();
  expect(first.metadata!.mimetype).toBe("image/jpeg");
  expect(first.metadata!.size).toBeLessThan(200_000);

  await page.goto("/store/laozhang");
  await page.getByRole("button", { name: "湯麵類", exact: true }).click();
  const photo = page.locator(".menu-card", { hasText: "海鮮湯麵" }).locator("img");
  await expect(photo).toBeVisible();
  await expect.poll(() => photo.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(720);
  await phoneScreenshot(page, "customer-menu-photo");

  // Files that are not photos are refused by the page and by the server.
  await page.goto("/merchant/products");
  await page.getByLabel("更換海鮮湯麵的照片").setInputFiles({ name: "x.png", mimeType: "image/png", buffer: Buffer.from("not a photo") });
  await expect(page.locator(".merchant-products-error")).toContainText("打不開");
  const upload = (tenantId: string, buffer: Buffer) => page.request.post("/api/merchant/products/photo", {
    multipart: { tenantId, productId: dish!.id, photo: { name: "photo.jpg", mimeType: "image/jpeg", buffer } },
  });
  expect((await upload(tenant!.id, Buffer.from("<svg onload=alert(1)>"))).status()).toBe(415);
  expect((await upload(tenant!.id, Buffer.alloc(520_000, 1))).status()).toBe(413);
  const { data: other } = await admin.from("tenants").insert({ name: "照片隔離測試店", slug: "photo-isolation" }).select("id").single();
  cleanup.otherTenantId = other!.id;
  expect((await upload(other!.id, tinyJpeg)).status()).toBe(403);
  // Nobody can write to or list the bucket from a browser.
  expect((await anonymous.storage.from("product-photos").upload(folder + "/x.jpg", tinyJpeg, { contentType: "image/jpeg" })).error).not.toBeNull();
  expect((await anonymous.storage.from("product-photos").list(folder)).data || []).toHaveLength(0);
  expect((await files()).map(file => file.name)).toEqual([first.name]);

  await page.getByLabel("更換海鮮湯麵的照片").setInputFiles({ name: "IMG_0002.png", mimeType: "image/png", buffer: png });
  await expect(page.locator(".merchant-products-notice")).toContainText("已更新");
  const replaced = await files();
  expect(replaced).toHaveLength(1);
  expect(replaced[0].name).not.toBe(first.name);

  page.once("dialog", dialog => void dialog.accept());
  await page.locator(".merchant-product-card", { hasText: "海鮮湯麵" }).getByRole("button", { name: "移除照片" }).click();
  await expect(page.locator(".merchant-products-notice")).toContainText("已移除");
  expect(await files()).toHaveLength(0);
  await page.goto("/store/laozhang");
  await page.getByRole("button", { name: "湯麵類", exact: true }).click();
  await expect(page.locator(".menu-card", { hasText: "海鮮湯麵" }).locator("img")).toHaveCount(0);
});
