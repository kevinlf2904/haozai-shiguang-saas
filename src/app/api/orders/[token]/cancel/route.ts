import { NextRequest } from "next/server";
import { NOTIFY_DEADLINE_MS, notifyCustomerCancelled, settleWithin } from "@/lib/push-notify.mjs";
import { forgetReadyDevices } from "@/lib/ready-notice.mjs";
import { findTrackedOrder, trackingJson } from "@/lib/tracked-order";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const fail = (error: string, status: number) => trackingJson({ error }, status);

/** The customer cancels an order the store has not accepted yet. */
export async function POST(_request: NextRequest, context: { params: Promise<{ token: string }> }) {
  const found = await findTrackedOrder((await context.params).token);
  if (found.response) return found.response;
  const { supabase, orderId } = found;

  // One conditional update, like the store's own: when the store presses 接受訂單 at the
  // same moment, whichever reaches the database first wins and the other changes nothing.
  const { data: cancelled, error } = await supabase.from("orders")
    .update({ status: "cancelled", customer_cancelled_at: new Date().toISOString() })
    .eq("id", orderId).eq("status", "pending").eq("payment_status", "unpaid")
    .select("id").maybeSingle();
  if (error) {
    console.error("customer_cancel_failed", JSON.stringify({ code: error.code || null }));
    return fail("目前無法取消，請稍後再試，或直接聯絡店家。", 503);
  }
  if (!cancelled) {
    const { data: order } = await supabase.from("orders")
      .select("status,payment_status,customer_cancelled_at").eq("id", orderId).maybeSingle();
    if (!order) return fail("目前無法確認訂單狀態，請重新整理本頁。", 503);
    // Pressed twice, or the first answer was lost.
    if (order.customer_cancelled_at) return trackingJson({ ok: true });
    if (order.status === "cancelled") return fail("店家已經取消這筆訂單。", 409);
    if (order.status === "pending") return fail("店家已經收款，請直接聯絡店家取消。", 409);
    return fail("店家已經接單，無法自己取消，請直接聯絡店家。", 409);
  }

  await settleWithin(Promise.all([
    forgetReadyDevices({ supabase, orderId }), notifyCustomerCancelled({ supabase, orderId }),
  ]), NOTIFY_DEADLINE_MS);
  return trackingJson({ ok: true });
}
