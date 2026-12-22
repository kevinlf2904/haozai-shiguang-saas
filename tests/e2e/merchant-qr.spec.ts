import { test, expect, type Page } from "@playwright/test";

const email = "e2e-owner@haoshiguang.test";
const password = "LocalOnly-E2E-Password-2026!";

// Skia writes one uncompressed "/Type /Page" object per printed page.
async function printedPages(page: Page) {
  const pdf = (await page.pdf({ preferCSSPageSize: true })).toString("latin1");
  return (pdf.match(/\/Type\s*\/Page\b(?!s)/g) || []).length;
}

test("店家可列印櫃台與各桌點餐 QR Code，並存成圖片", async ({ page }) => {
  await page.goto("/merchant/login");
  await page.getByLabel("電子郵件").fill(email);
  await page.getByLabel("密碼").fill(password);
  await page.getByRole("button", { name: "登入管理後台" }).click();
  await expect(page).toHaveURL(/\/merchant\/orders$/);

  await page.goto("/merchant/profile");
  await page.getByRole("link", { name: /列印店內點餐 QR Code/ }).click();
  await expect(page).toHaveURL(/\/merchant\/qr$/);
  await expect(page.getByRole("heading", { name: "點餐 QR Code" })).toBeVisible();

  const cards = page.locator(".qr-sheet img");
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toHaveAttribute("alt", /櫃台 點餐 QR Code/);
  await expect.poll(() => cards.first().evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth)).toBe(1050);
  await expect(page.locator(".qr-address a")).toHaveAttribute("href", "http://127.0.0.1:3000/store/laozhang");
  // This test server is not the public site, so the page must say so.
  await expect(page.getByText(/你現在開的是測試網址/)).toBeVisible();
  expect(await printedPages(page)).toBe(1);

  await page.getByRole("button", { name: /每桌一張/ }).click();
  await expect(cards).toHaveCount(0);
  await expect(page.getByRole("button", { name: "列印", exact: true })).toBeDisabled();
  await page.getByLabel("桌號").fill("1-4、吧台1");
  await expect(cards).toHaveCount(5);
  await expect(cards.last()).toHaveAttribute("alt", /桌號 吧台1 點餐 QR Code/);
  await expect(page.getByRole("button", { name: "列印（2 頁）" })).toBeEnabled();
  expect(await printedPages(page)).toBe(2);

  await page.emulateMedia({ media: "print" });
  await expect(page.locator(".qr-controls")).toBeHidden();
  await expect(page.getByRole("button", { name: "存成圖片（桌號 1）" })).toBeHidden();
  await expect(cards.first()).toBeVisible();
  await page.emulateMedia({ media: null });

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "存成圖片（桌號 1）" }).click();
  expect((await download).suggestedFilename()).toMatch(/桌號1-點餐QRCode\.jpg$/);

  await page.getByLabel("桌號").fill("1-100");
  await expect(page.getByText("一次最多 60 張，請分批列印。")).toBeVisible();
  await expect(cards).toHaveCount(0);
});

test("iPhone 存圖片走系統分享：取消不算錯，失敗會提示", async ({ browser }) => {
  const context = await browser.newContext({
    baseURL: "http://127.0.0.1:3000",
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  });
  try {
    const page = await context.newPage();
    await page.addInitScript(() => {
      const shared: string[] = [];
      const outcomes = ["AbortError", "NotAllowedError"];
      Object.assign(window, { shared });
      Object.defineProperty(navigator, "canShare", { value: () => true });
      Object.defineProperty(navigator, "share", { value: async ({ files }: { files: File[] }) => {
        shared.push(...files.map(file => file.type + (file.size > 10_000 ? "" : " empty")));
        throw new DOMException("stub", outcomes[shared.length - 1]);
      } });
    });
    const shared = () => page.evaluate(() => (window as unknown as { shared: string[] }).shared);
    await page.goto("/merchant/login");
    await page.getByLabel("電子郵件").fill(email);
    await page.getByLabel("密碼").fill(password);
    await page.getByRole("button", { name: "登入管理後台" }).click();
    await expect(page).toHaveURL(/\/merchant\/orders$/);
    await page.goto("/merchant/qr");

    const save = page.getByRole("button", { name: "存成圖片" });
    await save.click();
    await expect.poll(shared).toEqual(["image/jpeg"]);
    await expect(save).toBeEnabled();
    await expect(page.getByText(/圖片沒有存成功/)).toHaveCount(0);
    await save.click();
    await expect(page.getByText(/圖片沒有存成功/)).toBeVisible();
    expect(await shared()).toEqual(["image/jpeg", "image/jpeg"]);
  } finally {
    await context.close();
  }
});

test("掃桌上的 QR Code 會自動選內用並填好桌號，送單帶著桌號", async ({ page }) => {
  // Without a table number the page starts as takeaway, as before.
  await page.goto("/store/laozhang");
  await page.getByRole("button", { name: "飯類", exact: true }).click();
  await expect(page.locator(".fulfillment-switch .selected")).toHaveText("外帶");
  await expect(page.locator(".store-table-note")).toHaveCount(0);

  await page.goto("/store/laozhang?table=" + encodeURIComponent("吧台1"));
  await expect(page.locator(".store-table-note")).toContainText("內用 · 桌號 吧台1");
  await expect(page.locator(".fulfillment-switch .selected")).toHaveText("內用");
  await expect(page.getByLabel("桌號")).toHaveValue("吧台1");

  await page.getByRole("button", { name: "飯類", exact: true }).click();
  await page.getByRole("button", { name: "加入白飯" }).click();
  await page.getByLabel("稱呼").fill("E2E 掃碼");
  await page.getByLabel("聯絡電話").fill("0912000111");
  // The order itself is covered by the checkout tests; here only the request matters.
  let sent: { fulfillment?: string; tableLabel?: string } = {};
  await page.route("**/api/orders", async route => {
    sent = route.request().postDataJSON();
    await route.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ error: "測試不建立訂單" }) });
  });
  await page.getByRole("button", { name: /送出訂單/ }).click();
  await expect(page.getByText("測試不建立訂單")).toBeVisible();
  expect(sent).toMatchObject({ fulfillment: "dine_in", tableLabel: "吧台1" });

  // The customer can still change it.
  await page.getByRole("button", { name: "外帶", exact: true }).click();
  await expect(page.locator(".store-table-note")).toHaveCount(0);
});
