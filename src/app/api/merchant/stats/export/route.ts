import { NextRequest, NextResponse } from "next/server";
import { readStatsOrders, statsFail, statsMemberships, statsRefusal } from "@/lib/stats-access";
import {
  buildStatsCsv, datesRange, EXPORT_KINDS, exportFileName, isValidStatsMonth, monthDates, type ExportKind, type ExportOrder,
} from "@/lib/stats-export.mjs";
import { taipeiDateString } from "@/lib/store-hours.mjs";

export const runtime = "nodejs";

// No customer name, phone, table or note: the files get copied around.
const EXPORT_SELECT = "id,order_number,created_at,fulfillment,status,payment_status,total,order_items(product_id,product_name,quantity,line_total)";
// 20,000 orders a month.
const MAX_PAGES = 40;

const isKind = (value: string | null): value is ExportKind => value !== null && Object.hasOwn(EXPORT_KINDS, value);

/** One month of the sales summary as a file; same access as the page. */
export async function GET(request: NextRequest) {
  const access = await statsMemberships();
  if (access.response) return access.response;
  const { supabase, memberships } = access;
  const params = request.nextUrl.searchParams;
  const tenantId = params.get("tenantId") || "";
  const refusal = statsRefusal(memberships, tenantId);
  if (refusal) return refusal;

  const kind = params.get("kind");
  const month = params.get("month");
  if (!isKind(kind)) return statsFail("請選擇要下載的內容。", 400);
  if (!isValidStatsMonth(month)) return statsFail("月份格式錯誤。", 400);
  const dates = monthDates(month, taipeiDateString());
  if (!dates.length) return statsFail("不能下載未來的月份。", 400);

  const orders = await readStatsOrders<ExportOrder>(supabase, tenantId, datesRange(dates), EXPORT_SELECT, MAX_PAGES);
  if (orders === "error") return statsFail("無法讀取營業統計，請稍後再試。", 503);
  if (orders === "incomplete") return statsFail("這個月的訂單無法完整讀取，請稍後再試。", 503);

  const store = memberships.find(item => item.tenant_id === tenantId)?.tenants;
  const storeName = (Array.isArray(store) ? store[0] : store)?.name || "店家";
  return new NextResponse(buildStatsCsv(kind, orders, dates), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${kind}-${month}.csv"; filename*=UTF-8''${encodeURIComponent(exportFileName(storeName, kind, month, dates))}`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
