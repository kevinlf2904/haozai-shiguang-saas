// 「餐好了通知客人」: devices that asked, from the tracking page of one order, to be
// told once when that order is ready. Built on the store's Web Push setup.

import { deriveTrackingToken, hashTrackingToken, loadTrackingKeyRing } from "./order-tracking-crypto.mjs";
import { createPushSender, getVapidConfig } from "./push-notify.mjs";

export const MAX_READY_DEVICES = 5;

/**
 * The page the notification opens. Tracking links are not stored anywhere, so the
 * link is worked out again the way checkout did, and checked against its hash.
 */
async function trackingPath(supabase, orderId, slug, env) {
  const [{ data: link }, { data: checkout }] = await Promise.all([
    supabase.from("public_order_tracking").select("token_hash,key_version").eq("order_id", orderId).maybeSingle(),
    supabase.from("public_order_idempotency").select("idempotency_key").eq("order_id", orderId).maybeSingle(),
  ]);
  const secret = loadTrackingKeyRing(env)?.keys.get(link?.key_version);
  if (!secret || !checkout) return null;
  const token = deriveTrackingToken(slug, checkout.idempotency_key, secret);
  return hashTrackingToken(token, secret) === link.token_hash ? "/order/" + token : null;
}

/**
 * Tells every waiting device that the order is ready. Taking the rows out first
 * makes it once only, and leaves nothing behind. Shows the store's name and the
 * order number, nothing about the customer. Never throws.
 */
export async function notifyOrderReady({ supabase, orderId, env = process.env, sender }) {
  try {
    const { data: devices, error } = await supabase.from("order_ready_subscriptions").delete()
      .eq("order_id", orderId).select("endpoint,p256dh,auth_secret");
    if (error) {
      console.warn("ready_notice_unavailable", JSON.stringify({ code: error.code || null }));
      return "none";
    }
    if (!devices?.length) return "none";
    if (!getVapidConfig(env)) return "failed";

    const { data: order } = await supabase.from("orders")
      .select("order_number,fulfillment,tenants!orders_tenant_id_fkey(name,slug)").eq("id", orderId).maybeSingle();
    const store = order?.tenants;
    const url = store ? await trackingPath(supabase, orderId, store.slug, env) || "/store/" + store.slug : "/";
    const push = createPushSender({
      title: `${store?.name || "好在有食光"}｜餐點好了${order ? ` #${order.order_number}` : ""}`,
      body: order?.fulfillment === "dine_in" ? "您的餐點已經準備好了。" : "可以來取餐了，取餐時請告訴店員訂單編號。",
      url,
      tag: `ready-${orderId}`,
    }, env, sender);
    const results = await Promise.all(devices.map(push));
    return results.includes("sent") ? "sent" : "failed";
  } catch (error) {
    console.error("ready_notice_failed", JSON.stringify({ message: String(error?.message || error).slice(0, 200) }));
    return "failed";
  }
}

/** A cancelled order will never be ready. Best effort: the daily cleanup removes the rest. */
export async function forgetReadyDevices({ supabase, orderId }) {
  try { await supabase.from("order_ready_subscriptions").delete().eq("order_id", orderId); } catch { /* see above */ }
}
