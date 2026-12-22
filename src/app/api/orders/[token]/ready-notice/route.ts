import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { getVapidConfig, isAllowedPushEndpoint } from "@/lib/push-notify.mjs";
import { WAITING_ORDER_STATUSES } from "@/lib/polling-policy.mjs";
import { MAX_READY_DEVICES } from "@/lib/ready-notice.mjs";
import { findTrackedOrder, trackingJson } from "@/lib/tracked-order";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ token: string }> };
type Body = { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } | null } | null;

const fail = (error: string, status: number) => trackingJson({ error }, status);
const isText = (value: unknown, max: number): value is string => typeof value === "string" && value.length > 0 && value.length <= max;

/** Whether this order can notify, and which devices already asked (as hashes, for the device to find itself). */
export async function GET(_request: NextRequest, context: Context) {
  const found = await findTrackedOrder((await context.params).token);
  if (found.response) return found.response;
  const vapid = getVapidConfig();
  if (!vapid) return trackingJson({ available: false });
  const { data, error } = await found.supabase.from("order_ready_subscriptions").select("endpoint").eq("order_id", found.orderId);
  // The code can be deployed before the table exists.
  if (error) return trackingJson({ available: false });
  return trackingJson({
    available: true, publicKey: vapid.publicKey,
    devices: (data || []).map(row => createHash("sha256").update(row.endpoint).digest("hex")),
  });
}

export async function POST(request: NextRequest, context: Context) {
  const found = await findTrackedOrder((await context.params).token);
  if (found.response) return found.response;
  if (!getVapidConfig()) return fail("目前無法開啟通知。", 503);
  const body = await request.json().catch(() => null) as Body;
  const { endpoint, keys } = body || {};
  if (!isAllowedPushEndpoint(endpoint) || !isText(keys?.p256dh, 200) || !isText(keys?.auth, 100)) {
    return fail("通知資料不完整，請重新開啟。", 400);
  }
  const { supabase, orderId } = found;
  const devices = () => supabase.from("order_ready_subscriptions");

  const { data: existing, error: readError } = await devices().select("endpoint").eq("order_id", orderId);
  if (readError) return fail("目前無法開啟通知，請稍後再試。", 503);
  if (existing.length >= MAX_READY_DEVICES && !existing.some(row => row.endpoint === endpoint)) {
    return fail(`一筆訂單最多 ${MAX_READY_DEVICES} 台裝置開啟通知。`, 409);
  }
  const { error } = await devices().upsert(
    { order_id: orderId, endpoint, p256dh: keys.p256dh, auth_secret: keys.auth }, { onConflict: "order_id,endpoint" });
  if (error) return fail("目前無法開啟通知，請稍後再試。", 503);

  // Checked after saving: if the store marks the order ready at this very moment,
  // either that notification finds this device or the customer is told here.
  const { data: order } = await supabase.from("orders").select("status").eq("id", orderId).maybeSingle();
  if (order && !WAITING_ORDER_STATUSES.includes(order.status)) {
    await devices().delete().eq("order_id", orderId).eq("endpoint", endpoint);
    return fail(order.status === "ready" ? "餐點已經好了，不用再等通知。" : "這筆訂單已經結束，不會再有通知。", 409);
  }
  return trackingJson({ ok: true });
}

export async function DELETE(request: NextRequest, context: Context) {
  const found = await findTrackedOrder((await context.params).token);
  if (found.response) return found.response;
  const body = await request.json().catch(() => null) as Body;
  if (!isAllowedPushEndpoint(body?.endpoint)) return fail("通知資料不完整。", 400);
  const { error } = await found.supabase.from("order_ready_subscriptions").delete()
    .eq("order_id", found.orderId).eq("endpoint", body.endpoint);
  if (error) return fail("目前無法關閉通知，請稍後再試。", 503);
  return trackingJson({ ok: true });
}
