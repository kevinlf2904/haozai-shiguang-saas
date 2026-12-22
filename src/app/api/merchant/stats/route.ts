import { NextRequest, NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { liveMemberships } from "@/lib/merchant-tenants";
import { isValidStatsDate, summarizeDailyOrders, taipeiDayRange, type StatsOrder } from "@/lib/daily-stats.mjs";
import { taipeiDateString } from "@/lib/store-hours.mjs";

export const runtime = "nodejs";

// No customer name, phone or note: the summary does not need them.
const STATS_SELECT = "id,status,payment_status,total,order_items(product_id,product_name,quantity,line_total)";
const PAGE_SIZE = 500;
const MAX_PAGES = 10;
const noStore = { headers: { "Cache-Control": "no-store" } };

const fail = (message: string, status: number) => NextResponse.json({ error: message }, { status });

export async function GET(request: NextRequest) {
  const supabase = await createSupabaseServerClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return fail("請先登入店家管理帳號。", 401);

  const { data: membershipRows, error: membershipError } = await supabase.from("memberships")
    .select("tenant_id,role,tenants(id,name,slug,status)").eq("user_id", user.id);
  if (membershipError) return fail("無法讀取店家權限。", 403);
  const memberships = liveMemberships(membershipRows);

  const tenantId = request.nextUrl.searchParams.get("tenantId");
  if (!tenantId) return NextResponse.json({ memberships }, noStore);
  const role = memberships.find(item => item.tenant_id === tenantId)?.role;
  if (!role) return fail("沒有這間店的查看權限。", 403);
  if (role !== "owner" && role !== "manager") return fail("只有店家負責人及管理者可以查看營業統計。", 403);

  const today = taipeiDateString();
  const date = request.nextUrl.searchParams.get("date") || today;
  if (!isValidStatsDate(date)) return fail("日期格式錯誤。", 400);
  if (date > today) return fail("不能查詢未來的日期。", 400);
  const range = taipeiDayRange(date);
  if (!range) return fail("日期格式錯誤。", 400);

  // Read every order of the day in pages. The exact count decides when to stop,
  // so a lower server-side row limit can never silently shorten the totals.
  const orders: StatsOrder[] = [];
  let expected = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const { data, count, error } = await supabase.from("orders")
      .select(STATS_SELECT, { count: "exact" })
      .eq("tenant_id", tenantId)
      .gte("created_at", range.startIso)
      .lt("created_at", range.endIso)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(orders.length, orders.length + PAGE_SIZE - 1);
    if (error || count === null) return fail("無法讀取營業統計，請稍後再試。", 503);
    orders.push(...((data || []) as unknown as StatsOrder[]));
    expected = count;
    if (!data?.length || orders.length >= expected) break;
  }
  // Better no number than a wrong one.
  if (orders.length < expected) return fail("當天訂單太多，無法完整統計，請聯繫系統管理員。", 503);

  return NextResponse.json({ date, today, summary: summarizeDailyOrders(orders) }, noStore);
}
