import "server-only";
import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { liveMemberships } from "@/lib/merchant-tenants";
import type { StatsOrder } from "@/lib/daily-stats.mjs";
import { selectWithOptionalColumn } from "@/lib/optional-columns.mjs";

// Who may see the sales summary and how its orders are read; shared by the page
// and the download, so both always show the same numbers.

type Client = Awaited<ReturnType<typeof createSupabaseServerClient>>;
const PAGE_SIZE = 500;

export const statsFail = (message: string, status: number) => NextResponse.json({ error: message }, { status });

/** The signed-in user's stores. */
export async function statsMemberships() {
  const supabase = await createSupabaseServerClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return { response: statsFail("請先登入店家管理帳號。", 401) };
  const { data, error } = await supabase.from("memberships")
    .select("tenant_id,role,tenants(id,name,slug,status)").eq("user_id", user.id);
  if (error) return { response: statsFail("無法讀取店家權限。", 403) };
  return { supabase, memberships: liveMemberships(data) };
}

/** The refusal for a store whose sales this user may not see, or null. */
export function statsRefusal(memberships: { tenant_id: string; role: string }[], tenantId: string) {
  const role = memberships.find(item => item.tenant_id === tenantId)?.role;
  if (!role) return statsFail("沒有這間店的查看權限。", 403);
  if (role !== "owner" && role !== "manager") return statsFail("只有店家負責人及管理者可以查看營業統計。", 403);
  return null;
}

async function readOnce<T extends StatsOrder>(
  supabase: Client, tenantId: string, range: { startIso: string; endIso: string }, columns: string, maxPages: number,
): Promise<T[] | "incomplete" | "error"> {
  const orders = new Map<string, T>();
  let read = 0;
  for (let page = 0; page < maxPages; page += 1) {
    const { data, count, error } = await selectWithOptionalColumn(selected => supabase.from("orders")
      .select(selected, { count: "exact" })
      .eq("tenant_id", tenantId)
      .gte("created_at", range.startIso)
      .lt("created_at", range.endIso)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(read, read + PAGE_SIZE - 1), "source", columns);
    if (error || count === null) return "error";
    const rows = (data || []) as unknown as (T & { id: string })[];
    for (const row of rows) orders.set(row.id, row);
    read += rows.length;
    if (read >= count) return orders.size === count ? Array.from(orders.values()) : "incomplete";
    if (!rows.length) return "incomplete";
  }
  return "incomplete";
}

/**
 * Every order placed in the range, oldest first, read in pages and de-duplicated
 * by id. The exact count decides when the read is complete, so a lower server-side
 * row limit or an order added between pages cannot silently change the totals.
 * (Orders are never deleted by the app; a manual delete mid-read is not detected.)
 *
 * An order committed between two pages can shift the paging, so an incomplete
 * read is tried once more before giving up. Better no number than a wrong one.
 */
export async function readStatsOrders<T extends StatsOrder>(
  supabase: Client, tenantId: string, range: { startIso: string; endIso: string }, columns: string, maxPages: number,
) {
  const first = await readOnce<T>(supabase, tenantId, range, columns, maxPages);
  return first === "incomplete" ? readOnce<T>(supabase, tenantId, range, columns, maxPages) : first;
}
