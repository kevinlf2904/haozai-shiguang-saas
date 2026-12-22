"use client";

import { useEffect, useState } from "react";
import {
  canUsePush, currentPushSubscription, ensurePushSubscription, isIos, isStandalone, savePushSubscription,
} from "@/lib/browser-push";

type NoticeState = "hidden" | "unsupported" | "ios-home-screen" | "ios-outdated" | "denied" | "off" | "on";

const hints: Record<Exclude<NoticeState, "hidden">, string> = {
  unsupported: "這個瀏覽器收不到通知，請留意本頁的進度。Android 手機可以改用 Chrome 開啟這個連結。",
  "ios-home-screen": "iPhone 要先把本頁加到主畫面才收得到：用 Safari 開啟這個連結，按「分享」→「加入主畫面」，再從主畫面打開，就會看到開啟通知的按鈕。",
  "ios-outdated": "iPhone 要更新到 iOS 16.4 以上才收得到通知，請留意本頁的進度。",
  denied: "這個網站的通知已被封鎖，請到瀏覽器或手機的設定允許通知，再重新整理本頁。",
  off: "開啟後不用一直看著本頁，餐點好了手機會跳通知。",
  on: "餐點好了會通知這台裝置，可以先關掉本頁。訂單若被店家取消則不會通知。",
};

async function sha256(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Lets the customer ask for one notification when this order is ready. */
export default function ReadyNotice({ token }: { token: string }) {
  const url = `/api/orders/${token}/ready-notice`;
  const [state, setState] = useState<NoticeState>("hidden");
  const [publicKey, setPublicKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    const check = async (): Promise<NoticeState> => {
      const response = await fetch(url, { cache: "no-store" });
      const result = await response.json() as { available?: boolean; publicKey?: string; devices?: string[] };
      if (!response.ok || !result.available || !result.publicKey) return "hidden";
      if (!canUsePush()) return !isIos() ? "unsupported" : isStandalone() ? "ios-outdated" : "ios-home-screen";
      if (active) setPublicKey(result.publicKey);
      if (Notification.permission === "denied") return "denied";
      const subscription = Notification.permission === "granted" ? await currentPushSubscription() : null;
      return subscription && result.devices?.includes(await sha256(subscription.endpoint)) ? "on" : "off";
    };
    // Progress is still shown on the page, so a failed check only leaves this part out.
    check().catch((): NoticeState => "hidden").then(next => { if (active) setState(next); });
    return () => { active = false; };
  }, [url]);

  async function run(action: () => Promise<NoticeState>) {
    setBusy(true); setError("");
    try { setState(await action()); } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : "沒有成功，請再試一次。");
    } finally { setBusy(false); }
  }

  const enable = () => run(async () => {
    const permission = await Notification.requestPermission();
    if (permission !== "granted") return permission === "denied" ? "denied" : "off";
    await savePushSubscription(url, await ensurePushSubscription(publicKey).catch(() => {
      throw new Error("這台裝置目前無法開啟通知，請稍後再試。");
    }));
    return "on";
  });

  const disable = () => run(async () => {
    // Only this order's request: the device may also receive a store's new orders.
    const subscription = await currentPushSubscription();
    if (!subscription) return "off";
    const response = await fetch(url, {
      method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: subscription.endpoint }),
    });
    if (!response.ok) throw new Error("目前無法關閉通知，請稍後再試。");
    return "off";
  });

  if (state === "hidden") return null;
  return <section className="tracking-notice" aria-label="餐點好了通知我">
    <div><strong>{state === "on" ? "已開啟取餐通知" : "餐點好了通知我"}</strong><span>{hints[state]}</span>
      {error && <span className="tracking-notice-error" role="alert">{error}</span>}</div>
    {state === "off" && <button type="button" disabled={busy} onClick={() => void enable()}>{busy ? "開啟中…" : "開啟通知"}</button>}
    {state === "on" && <button type="button" className="is-quiet" disabled={busy} onClick={() => void disable()}>不用通知了</button>}
  </section>;
}
