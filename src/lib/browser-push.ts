// Web Push in the browser, shared by the store's order screen and the customer's
// tracking page. Both use the one subscription a device can have; the server keeps
// separate lists of who wants which notification. So having a subscription does not
// mean this device asked for a store's new orders; that is remembered below.

import { readStored, writeStored } from "./browser-storage";

const STORE_PUSH_KEY = "haoshiguang_store_push";
/** Somebody turned on a store's new-order notifications on this device. */
export const wantsStorePush = () => readStored(STORE_PUSH_KEY) === "1";
export const rememberStorePush = (wanted: boolean) => writeStored(STORE_PUSH_KEY, wanted ? "1" : null);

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

/** False when it was made for other server keys: the push service would refuse every notification. */
function isForKey(subscription: PushSubscription, key: Uint8Array) {
  const made = subscription.options?.applicationServerKey;
  if (!made) return true;
  const bytes = new Uint8Array(made);
  return bytes.length === key.length && bytes.every((byte, index) => byte === key[index]);
}

/** This device's subscription, made when there is no usable one yet. Ask for permission first. */
export async function ensurePushSubscription(publicKey: string) {
  const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  await navigator.serviceWorker.ready;
  const key = base64UrlToUint8Array(publicKey);
  const existing = await registration.pushManager.getSubscription();
  if (existing && isForKey(existing, key)) return existing;
  await existing?.unsubscribe();
  // A new subscription is only for what is being turned on now.
  rememberStorePush(false);
  return registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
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
