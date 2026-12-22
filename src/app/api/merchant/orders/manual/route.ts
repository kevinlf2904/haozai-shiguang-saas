import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { canStoreItemNotes } from "@/lib/item-notes.mjs";
import { parseMerchantOrder } from "@/lib/merchant-order.mjs";

export const runtime = "nodejs";

const fail = (message: string, status: number) => NextResponse.json({ error: message }, { status });

const refusals: [code: string, message: string, status: number][] = [
  ["not_a_member", "沒有這間店的加單權限。", 403],
  ["store_unavailable", "店家通過平台審核後才能加單。", 409],
  ["item_sold_out", "有餐點今天已設為售完；還有的話，請先到商品管理按「取消售完」。", 409],
  ["item_unavailable_or_invalid", "部分餐點已停售或資料有變動，請重新整理菜單。", 409],
  ["modifier_selection_invalid", "餐點規格已變更或選擇不完整，請重新選擇。", 409],
  ["pickup_time_unavailable", "取餐時間已經過了，請重新填寫。", 409],
  ["order_total_exceeds_limit", "訂單金額超過系統允許上限。", 400],
  ["idempotency_key_payload_mismatch", "這筆加單剛才已經送出過，請重新整理頁面後再加。", 409],
];

/** 店內加單: a member of the store keys in a phone or walk-in order. */
export async function POST(request: NextRequest) {
  const supabase = await createSupabaseServerClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return fail("請先登入店家管理帳號。", 401);

  let body: unknown;
  try { body = await request.json(); } catch { return fail("請確認訂單資料格式。", 400); }
  const parsed = parseMerchantOrder(body);
  if (!parsed.value) return fail(parsed.error, 400);
  const order = parsed.value;
  const idempotencyKey = request.headers.get("idempotency-key") || "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
    return fail("訂單識別碼無效，請重新整理頁面。", 400);
  }

  let admin: ReturnType<typeof createSupabaseAdminClient>;
  try { admin = createSupabaseAdminClient(); } catch { return fail("加單服務尚未設定，請稍後再試。", 503); }
  if (order.items.some(item => item.note)) {
    const canStore = await canStoreItemNotes(admin);
    if (canStore === null) return fail("系統忙碌中，還不確定有沒有加進去。", 500);
    if (!canStore) return fail("目前還不能幫每道菜寫備註，請清空後寫在整張訂單的備註。", 409);
  }
  // The database checks that this user belongs to the store and sets every price.
  const { data, error } = await admin.rpc("create_merchant_order", {
    p_actor: user.id,
    p_tenant_id: order.tenantId,
    p_source: order.source,
    p_customer_name: order.customerName,
    p_customer_phone: order.customerPhone,
    p_fulfillment: order.fulfillment,
    p_table_label: order.tableLabel,
    p_note: order.note,
    p_pickup_at: order.pickupAt,
    p_is_paid: order.isPaid,
    p_is_completed: order.isCompleted,
    p_items: order.items,
    p_idempotency_key: idempotencyKey,
    p_request_hash: createHash("sha256").update(JSON.stringify(order)).digest("hex"),
  });
  if (error) {
    const refusal = refusals.find(([code]) => error.message.includes(code));
    if (refusal) return fail(refusal[1], refusal[2]);
    // Definitely not created, so the page may let the store edit and try again.
    if (error.code === "PGRST202" || error.code === "42703") return fail("店內加單還沒啟用（資料庫尚未更新），請稍後再試。", 409);
    if (error.code === "22023") return fail("訂單資料不完整或格式有誤，請重新確認。", 400);
    console.error("merchant_order_create_failed", JSON.stringify({ code: error.code || null }));
    return fail("系統忙碌中，還不確定有沒有加進去。", 500);
  }
  return NextResponse.json({ order: data }, { status: 201 });
}
