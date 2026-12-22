import type { Page } from "@playwright/test";

const PHONE = { width: 390, height: 844 };

/** Saves how the page looks on a phone (kept as a CI artifact), then restores the window size. */
export async function phoneScreenshot(page: Page, name: string) {
  const before = page.viewportSize();
  await page.setViewportSize(PHONE);
  // Wait out smooth scrolling and lazy photos.
  await page.waitForTimeout(400);
  await page.screenshot({ path: `phone-screenshots/${name}.png`, fullPage: true });
  if (before) await page.setViewportSize(before);
}
