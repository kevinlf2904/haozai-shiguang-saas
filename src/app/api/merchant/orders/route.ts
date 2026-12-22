import { NextRequest, NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  ACTIVE_ORDER_STATUSES,
  ACTIVE_ORDERS_SAFETY_LIMIT,
  ALL_ORDERS_LIMIT,
  buildActiveOrdersCutoffIso,
  isValidMerchantOrdersScope,
  mergeActiveAndRecentOrders,
  RECENT_TERMINAL_ORDERS_LIMIT,
  sliceActiveOrderWindow,
  TERMINAL_ORDER_STATUSES,
} from "@/lib/polling-policy.mjs";
import { selectWithPickupColumns } from "@/lib/pickup-time.mjs";
import { selectWithItemNotes } from "@/lib/item-notes.mjs";
import { NOTIFY_DEADLINE_MS, settleWithin } from "@/lib/push-notify.mjs";
import { forgetReadyDevices, notifyOrderReady, type ReadyNoticeResult } from "@/lib/ready-notice.mjs";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { selectWithOptionalColumn } from "@/lib/optional-columns.mjs";

export const runtime = "nodejs";

type OrderStatus = "pending" | "accepted" | "preparing" | "ready" | "completed" | "cancelled";
const allowedStatuses: OrderStatus[] = ["pending", "accepted", "preparing", "ready", "completed", "cancelled"];
const transitions: Record<OrderStatus, OrderStatus[]> = {
  pending: ["accepted", "cancelled"],
  accepted: ["preparing", "cancelled"],
  preparing: ["ready", "cancelled"],
  ready: ["completed"],
  completed: [],
  cancelled: [],
};
// A mistyped 店內加單 may already be marked ready or completed; the store can still
// void it. Same exception as enforce_order_status_transition in the database.
const canVoid = (source: unknown, from: OrderStatus, to: OrderStatus) =>
  typeof source === "string" && source !== "online" && (from === "ready" || from === "completed") && to === "cancelled";
const ORDER_SELECT =
  "id,order_number,customer_name,customer_phone,fulfillment,table_label,note,status,payment_status,total,created_at,order_items(id,product_name,unit_price,quantity,line_total,order_item_options(group_name,option_name,price_delta))";
type OrderRow = { id: string; status: string; created_at: string };
type OrdersResult = { data: OrderRow[] | null; error: { code?: string; message: string } | null };
const readOrders = (query: (columns: string) => PromiseLike<OrdersResult>) =>
  selectWithItemNotes(noted => selectWithOptionalColumn(
    sourced => selectWithOptionalColumn(
      columns => selectWithPickupColumns(query, "requested_pickup_at,due_at", columns), "customer_cancelled_at", sourced),
    "source", noted), ORDER_SELECT);
const error = (message: string, status: number) => NextResponse.json({ error: message }, { status });
const customerCancelled = () => error("客人已經取消這筆訂單，請不要製作。", 409);

/** Tells the customer's phone when the food is ready; waits so the send is not cut off, but never for long. */
async function tellCustomer(orderId: string, status: OrderStatus): Promise<ReadyNoticeResult | "unknown"> {
  if (status !== "ready" && status !== "cancelled") return "none";
  let supabase: ReturnType<typeof createSupabaseAdminClient>;
  try { supabase = createSupabaseAdminClient(); } catch { return "none"; }
  if (status === "ready") return settleWithin(notifyOrderReady({ supabase, orderId }), NOTIFY_DEADLINE_MS, "unknown" as const);
  await settleWithin(forgetReadyDevices({ supabase, orderId }), NOTIFY_DEADLINE_MS);
  return "none";
}

async function authenticatedClient() {
  const supabase = await createSupabaseServerClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return { supabase: null, response: error("請先登入店家管理帳號。", 401) };
  return { supabase, response: null };
}

export async function GET(request: NextRequest) {
  const { supabase, response } = await authenticatedClient();
  if (response || !supabase) return response;

  const rawScope = request.nextUrl.searchParams.get("scope");
  const scope = rawScope === null ? "all" : rawScope;
  if (!isValidMerchantOrdersScope(scope)) {
    return error("不支援的訂單查詢範圍。", 400);
  }

  if (scope === "active") {
    const cutoffIso = buildActiveOrdersCutoffIso();
    const [activeResult, recentTerminalResult] = await Promise.all([
      readOrders(columns => supabase
        .from("orders")
        .select(columns)
        .in("status", [...ACTIVE_ORDER_STATUSES])
        .order("created_at", { ascending: false })
        .limit(ACTIVE_ORDERS_SAFETY_LIMIT + 1)
        .returns<OrderRow[]>()),
      readOrders(columns => supabase
        .from("orders")
        .select(columns)
        .in("status", [...TERMINAL_ORDER_STATUSES])
        .gte("created_at", cutoffIso)
        .order("created_at", { ascending: false })
        .limit(RECENT_TERMINAL_ORDERS_LIMIT)
        .returns<OrderRow[]>()),
    ]);

    if (activeResult.error || recentTerminalResult.error) {
      return error("無法讀取訂單，請確認帳號已加入店家並具備訂單讀取權限。", 403);
    }

    const activeWindow = sliceActiveOrderWindow(activeResult.data || [], ACTIVE_ORDERS_SAFETY_LIMIT);
    const orders = mergeActiveAndRecentOrders(
      activeWindow.orders,
      recentTerminalResult.data || [],
    );
    return NextResponse.json(
      {
        orders,
        scope,
        activeOrdersTruncated: activeWindow.truncated,
        activeOrdersLimit: activeWindow.limit,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  const { data, error: queryError } = await readOrders(columns => supabase
    .from("orders")
    .select(columns)
    .order("created_at", { ascending: false })
    .limit(ALL_ORDERS_LIMIT)
    .returns<OrderRow[]>());
  if (queryError) return error("無法讀取訂單，請確認帳號已加入店家並具備訂單讀取權限。", 403);
  return NextResponse.json(
    {
      orders: data || [],
      scope,
      activeOrdersTruncated: false,
      activeOrdersLimit: ACTIVE_ORDERS_SAFETY_LIMIT,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

type PaymentStatus = "unpaid" | "paid";
const paymentTransitions: Record<string, PaymentStatus[]> = {
  unpaid: ["paid"],
  paid: ["unpaid"],
};
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function PATCH(request: NextRequest) {
  const { supabase, response } = await authenticatedClient();
  if (response || !supabase) return response;

  let body: { orderId?: unknown; status?: unknown; paymentStatus?: unknown };
  try {
    body = await request.json() as { orderId?: unknown; status?: unknown; paymentStatus?: unknown };
  } catch {
    return error("請確認更新資料格式。", 400);
  }
  if (typeof body.orderId !== "string" || !UUID_PATTERN.test(body.orderId)) {
    return error("訂單識別碼格式錯誤。", 400);
  }
  const hasStatus = body.status !== undefined;
  const hasPayment = body.paymentStatus !== undefined;
  if (hasStatus === hasPayment) {
    return error("每次只能更新訂單狀態或付款狀態其中一項。", 400);
  }

  if (hasPayment) {
    if (body.paymentStatus !== "paid" && body.paymentStatus !== "unpaid") {
      return error("不支援的付款狀態。", 400);
    }
    const nextPayment = body.paymentStatus as PaymentStatus;
    const { data: current, error: readError } = await supabase
      .from("orders").select("payment_status").eq("id", body.orderId).maybeSingle();
    if (readError || !current) return error("找不到訂單或沒有查看權限。", 404);
    const currentPayment = String(current.payment_status);
    if (!(paymentTransitions[currentPayment] || []).includes(nextPayment)) {
      return error("此訂單目前不能變更成這個付款狀態。", 409);
    }
    const update = supabase
      .from("orders")
      .update({ payment_status: nextPayment })
      .eq("id", body.orderId)
      .eq("payment_status", currentPayment);
    // The customer may have cancelled since this screen was loaded. Back to unpaid
    // stays possible, for money the store has given back.
    const { data: updated, error: updateError } = await (nextPayment === "paid" ? update.neq("status", "cancelled") : update)
      .select("id,payment_status")
      .maybeSingle();
    if (updateError) return error("更新失敗，請確認店家權限。", 403);
    if (!updated) {
      const { data: latest } = await supabase.from("orders").select("status").eq("id", body.orderId).maybeSingle();
      return error(latest?.status === "cancelled" ? "這筆訂單已經取消，沒有標記付款。如果已經收了錢，請退還給客人。"
        : "付款狀態已被其他人更新，請重新整理。", 409);
    }
    return NextResponse.json({ order: updated });
  }

  if (typeof body.status !== "string" || !allowedStatuses.includes(body.status as OrderStatus)) {
    return error("不支援的訂單狀態。", 400);
  }

  const readCurrent = () => selectWithOptionalColumn(sourced => selectWithOptionalColumn(
    columns => supabase.from("orders").select(columns).eq("id", body.orderId as string)
      .returns<{ status: OrderStatus; source?: string; customer_cancelled_at?: string | null }[]>().maybeSingle(),
    "customer_cancelled_at", sourced), "source", "status");
  const { data: current, error: readError } = await readCurrent();
  if (readError || !current) return error("找不到訂單或沒有查看權限。", 404);

  const currentStatus = current.status;
  const nextStatus = body.status as OrderStatus;
  if (current.customer_cancelled_at) return customerCancelled();
  if (!transitions[currentStatus].includes(nextStatus) && !canVoid(current.source, currentStatus, nextStatus)) {
    return error("此訂單目前不能進行這項狀態變更。", 409);
  }

  const { data: updated, error: updateError } = await supabase
    .from("orders")
    .update({ status: nextStatus })
    .eq("id", body.orderId)
    .eq("status", currentStatus)
    .select("id,status")
    .maybeSingle();

  if (updateError) return error("更新失敗，請確認店家權限。", 403);
  if (!updated) {
    // The customer may have cancelled between the two steps above.
    return (await readCurrent()).data?.customer_cancelled_at ? customerCancelled()
      : error("訂單狀態已被其他人更新，請重新整理。", 409);
  }
  return NextResponse.json({ order: updated, customerNotice: await tellCustomer(updated.id, nextStatus) });
}
