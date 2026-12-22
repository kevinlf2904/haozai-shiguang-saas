import { NextRequest, NextResponse } from "next/server";
import { isValidStatsDate, summarizeDailyOrders, taipeiDayRange } from "@/lib/daily-stats.mjs";
import { readStatsOrders, statsFail, statsMemberships, statsRefusal } from "@/lib/stats-access";
import { taipeiDateString } from "@/lib/store-hours.mjs";

export const runtime = "nodejs";

// No customer name, phone or note: the summary does not need them.
const STATS_SELECT = "id,status,payment_status,total,order_items(product_id,product_name,quantity,line_total)";
const MAX_PAGES = 10;
const noStore = { headers: { "Cache-Control": "no-store" } };

export async function GET(request: NextRequest) {
  const access = await statsMemberships();
  if (access.response) return access.response;
  const { supabase, memberships } = access;

  const tenantId = request.nextUrl.searchParams.get("tenantId");
  if (!tenantId) return NextResponse.json({ memberships }, noStore);
  const refusal = statsRefusal(memberships, tenantId);
  if (refusal) return refusal;

  const today = taipeiDateString();
  const date = request.nextUrl.searchParams.get("date") || today;
  if (!isValidStatsDate(date)) return statsFail("日期格式錯誤。", 400);
  if (date > today) return statsFail("不能查詢未來的日期。", 400);
  const range = taipeiDayRange(date);
  if (!range) return statsFail("日期格式錯誤。", 400);

  const orders = await readStatsOrders(supabase, tenantId, range, STATS_SELECT, MAX_PAGES);
  if (orders === "error") return statsFail("無法讀取營業統計，請稍後再試。", 503);
  if (orders === "incomplete") return statsFail("當天訂單無法完整讀取，請稍後重新整理。", 503);

  return NextResponse.json({ date, today, summary: summarizeDailyOrders(orders) }, noStore);
}
