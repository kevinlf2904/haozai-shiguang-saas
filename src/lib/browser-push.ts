// Web Push in the browser, shared by the store's order screen and the customer's
// tracking page. Both use one subscription per device; the server keeps separate
// lists of who wants which notification. So having a subscription says nothing about
// which ones were asked for, and turning one off must not unsubscribe.

export function canUsePush() {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

export function isIos() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

/** Opened from the home screen, which iOS requires before it allows notifications. */
export function isStandalone() {
  return window.matchMedia?.("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

function base64UrlToUint8Array(value: string) {
  const padded = (value + "=".repeat((4 - (value.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(padded);
  return Uint8Array.from(raw, character => character.charCodeAt(0));
}

export async function currentPushSubscription() {
  const registration = await navigator.serviceWorker.getRegistration("/");
  return await registration?.pushManager.getSubscription() ?? null;
}

/** Whether this device is in a list our API gave (SHA-256 of each push address). */
export async function isDeviceListed(devices: string[] | undefined) {
  const subscription = devices?.length && Notification.permission === "granted" ? await currentPushSubscription() : null;
  if (!subscription) return false;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(subscription.endpoint));
  return devices!.includes(Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join(""));
}

/** This device's subscription, made when there is none yet. Ask for permission first. */
export async function ensurePushSubscription(publicKey: string) {
  const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  await navigator.serviceWorker.ready;
  return await registration.pushManager.getSubscription() || await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: base64UrlToUint8Array(publicKey),
  });
}

/** Sends the device to one of our APIs; throws the API's own message when refused. */
export async function savePushSubscription(url: string, subscription: PushSubscription) {
  const { endpoint, keys } = subscription.toJSON();
  const response = await fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint, keys }),
  });
  if (response.ok) return;
  const result = await response.json().catch(() => ({})) as { error?: string };
  throw new Error(result.error || "無法儲存推播設定。");
}
