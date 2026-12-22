import { NextRequest, NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { liveMemberships } from "@/lib/merchant-tenants";
import { cleanAnnouncement, MAX_ANNOUNCEMENT, selectWithAnnouncement } from "@/lib/announcement.mjs";
import { isColumnMissing } from "@/lib/optional-columns.mjs";
import { taipeiDateString } from "@/lib/store-hours.mjs";
import { PICKUP_INTERVALS, selectWithPickupColumns } from "@/lib/pickup-time.mjs";

export const runtime = "nodejs";

const fail = (message: string, status: number) => NextResponse.json({ error: message }, { status });
const days = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
type Day = typeof days[number];
type Slot = { open: string; close: string };
type Hours = Partial<Record<Day, Slot[]>>;
type SettingsBody = { tenantId?: unknown; isAcceptingOrders?: unknown; prepTimeMinutes?: unknown; weeklyHours?: unknown; closedDates?: unknown; pickupIntervalMinutes?: unknown; announcement?: unknown; announcementTodayOnly?: unknown };

function validHours(value: unknown): value is Hours {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some(key => !days.includes(key as Day))) return false;
  for (const slots of Object.values(record)) {
    if (!Array.isArray(slots) || slots.length > 2) return false;
    let previousClose = "";
    for (const slot of slots) {
      if (!slot || typeof slot !== "object") return false;
      const { open, close } = slot as Record<string, unknown>;
      if (typeof open !== "string" || typeof close !== "string" ||
          !/^([01]\d|2[0-3]):[0-5]\d$/.test(open) ||
          !/^([01]\d|2[0-3]):[0-5]\d$/.test(close) || open >= close ||
          (previousClose && open < previousClose)) return false;
      previousClose = close;
    }
  }
  return true;
}

function validDates(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 90 &&
    value.every(date => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
      !Number.isNaN(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date) &&
    new Set(value).size === value.length;
}

async function context() {
  const supabase = await createSupabaseServerClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) return { supabase: null, userId: null, response: fail("請先登入店家管理帳號。", 401) };
  return { supabase, userId: user.id, response: null };
}

type Client = NonNullable<Awaited<ReturnType<typeof context>>["supabase"]>;

async function canManage(supabase: Client, userId: string, tenantId: string) {
  const { data } = await supabase.from("memberships").select("role")
    .eq("tenant_id", tenantId).eq("user_id", userId).maybeSingle();
  return data?.role === "owner" || data?.role === "manager";
}

export async function GET(request: NextRequest) {
  const { supabase, userId, response } = await context();
  if (response) return response;
  if (!supabase || !userId) return fail("請先登入店家管理帳號。", 401);
  const { data: membershipRows, error } = await supabase.from("memberships")
    .select("tenant_id,role,tenants(id,name,slug,status)").eq("user_id", userId);
  if (error) return fail("無法讀取店家權限。", 403);
  const memberships = liveMemberships(membershipRows);
  const tenantId = request.nextUrl.searchParams.get("tenantId");
  if (!tenantId) return NextResponse.json({ memberships: memberships || [] }, { headers: { "Cache-Control": "no-store" } });
  if (!(memberships || []).some(item => item.tenant_id === tenantId)) return fail("沒有這間店的查看權限。", 403);
  // Before the pickup-time or announcement migration the columns are missing and the page hides that setting.
  const { data, error: settingsError } = await selectWithAnnouncement(announced => selectWithPickupColumns(
    columns => supabase.from("store_settings").select(columns).eq("tenant_id", tenantId).maybeSingle(),
    "pickup_interval_minutes", announced), "tenant_id,is_accepting_orders,prep_time_minutes,weekly_hours,closed_dates,updated_at");
  if (settingsError) return fail("無法讀取營業設定，請確認資料庫 Migration。", 503);
  const role = memberships.find(item => item.tenant_id === tenantId)?.role;
  return NextResponse.json({
    settings: data || { tenant_id: tenantId, is_accepting_orders: true, prep_time_minutes: 20, weekly_hours: {}, closed_dates: [] },
    canManage: role === "owner" || role === "manager",
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(request: NextRequest) {
  const { supabase, userId, response } = await context();
  if (response) return response;
  if (!supabase || !userId) return fail("請先登入店家管理帳號。", 401);
  let body: SettingsBody;
  try { body = await request.json() as SettingsBody; } catch { return fail("請確認設定資料格式。", 400); }
  if (typeof body.tenantId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.tenantId)) return fail("店家識別碼格式錯誤。", 400);
  if (!(await canManage(supabase, userId, body.tenantId))) return fail("只有店家負責人或管理者可以修改營業設定。", 403);
  if (typeof body.isAcceptingOrders !== "boolean") return fail("接單狀態格式錯誤。", 400);
  if (!Number.isInteger(body.prepTimeMinutes) || (body.prepTimeMinutes as number) < 5 || (body.prepTimeMinutes as number) > 180) return fail("備餐時間需介於 5 至 180 分鐘。", 400);
  if (!validHours(body.weeklyHours)) return fail("營業時間格式錯誤；每日最多兩個時段，且結束時間須晚於開始時間。", 400);
  if (!validDates(body.closedDates)) return fail("公休日格式錯誤，最多可設定 90 天且不可重複。", 400);
  // Optional: left out by a page opened before the migration. NULL turns the choice off.
  const pickupInterval = body.pickupIntervalMinutes;
  if (pickupInterval !== undefined && pickupInterval !== null && !PICKUP_INTERVALS.includes(pickupInterval as number)) {
    return fail("取餐時間間隔格式錯誤。", 400);
  }
  const { data, error } = await supabase.from("store_settings").upsert({
    tenant_id: body.tenantId, is_accepting_orders: body.isAcceptingOrders,
    prep_time_minutes: body.prepTimeMinutes, weekly_hours: body.weeklyHours,
    closed_dates: body.closedDates, updated_at: new Date().toISOString(),
    ...(pickupInterval !== undefined ? { pickup_interval_minutes: pickupInterval } : {}),
  }, { onConflict: "tenant_id" }).select().single();
  if (error) {
    if (error.message === "tenant_not_active") return fail("店家通過平台審核後才能開始接單。", 409);
    return fail("儲存營業設定失敗，請確認 Migration 已套用。", 503);
  }
  return NextResponse.json({ settings: data });
}

// One change at a time: pause/resume from the order screen, or the announcement.
// Everything else stays exactly as the owner saved it.
export async function PATCH(request: NextRequest) {
  const { supabase, userId, response } = await context();
  if (response) return response;
  if (!supabase || !userId) return fail("請先登入店家管理帳號。", 401);
  let body: SettingsBody;
  try { body = await request.json() as SettingsBody; } catch { return fail("請確認設定資料格式。", 400); }
  if (typeof body.tenantId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.tenantId)) return fail("店家識別碼格式錯誤。", 400);
  if (body.announcement !== undefined) return saveAnnouncement(supabase, userId, body.tenantId, body);
  if (typeof body.isAcceptingOrders !== "boolean") return fail("接單狀態格式錯誤。", 400);
  if (!(await canManage(supabase, userId, body.tenantId))) return fail("只有店家負責人或管理者可以暫停或恢復接單。", 403);
  const { data, error } = await supabase.from("store_settings").upsert({
    tenant_id: body.tenantId, is_accepting_orders: body.isAcceptingOrders, updated_at: new Date().toISOString(),
  }, { onConflict: "tenant_id" })
    .select("tenant_id,is_accepting_orders,prep_time_minutes,weekly_hours,closed_dates,updated_at").single();
  if (error) {
    if (error.message === "tenant_not_active") return fail("店家通過平台審核後才能開始接單。", 409);
    return fail("更新接單狀態失敗，請稍後再試。", 503);
  }
  return NextResponse.json({ settings: data });
}

async function saveAnnouncement(supabase: Client, userId: string, tenantId: string, body: SettingsBody) {
  const announcement = cleanAnnouncement(body.announcement);
  if (announcement === null) return fail(`公告不可超過 ${MAX_ANNOUNCEMENT} 個字。`, 400);
  if (typeof body.announcementTodayOnly !== "boolean") return fail("請選擇公告要顯示多久。", 400);
  if (!(await canManage(supabase, userId, tenantId))) return fail("只有店家負責人或管理者可以修改公告。", 403);
  // Every store has its settings row from the start, so this never has to add one.
  const { data, error } = await supabase.from("store_settings").update({
    announcement, announcement_until: announcement && body.announcementTodayOnly ? taipeiDateString() : null,
    updated_at: new Date().toISOString(),
  }).eq("tenant_id", tenantId).select("announcement,announcement_until").maybeSingle();
  if (isColumnMissing(error, "announcement")) return fail("公告功能還沒啟用。", 409);
  if (error || !data) return fail("儲存公告失敗，請稍後再試。", 503);
  return NextResponse.json({ settings: data });
}
