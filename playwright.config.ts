import { generateKeyPairSync } from "node:crypto";
import { defineConfig } from "@playwright/test";

/** Throwaway Web Push keys, so pages offer notifications as they do in production. */
function testVapidKeys() {
  const { x, y, d } = generateKeyPairSync("ec", { namedCurve: "prime256v1" }).privateKey.export({ format: "jwk" });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(x!, "base64url"), Buffer.from(y!, "base64url")]);
  return { VAPID_PUBLIC_KEY: point.toString("base64url"), VAPID_PRIVATE_KEY: d!, VAPID_SUBJECT: "mailto:e2e@example.test" };
}

const trustedIpProvider =
  (process.env.TRUSTED_CLIENT_IP_PROVIDER || "netlify").trim().toLowerCase() === "vercel"
    ? "vercel"
    : "netlify";
const trustedIpHeader =
  trustedIpProvider === "vercel" ? "x-vercel-forwarded-for" : "x-nf-client-connection-ip";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "list",
  timeout: 60_000,
  use: {
    baseURL: "http://127.0.0.1:3000",
    // Local-only fixture that simulates the active hosting platform's ingress header.
    extraHTTPHeaders: { [trustedIpHeader]: "203.0.113.10" },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "npm run start -- --hostname 127.0.0.1",
    url: "http://127.0.0.1:3000",
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      ...process.env,
      ...testVapidKeys(),
      TRUSTED_CLIENT_IP_PROVIDER: trustedIpProvider,
    },
  },
});
