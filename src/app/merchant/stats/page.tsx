"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { isValidStatsDate, shiftStatsDate, type DailySummary } from "@/lib/daily-stats.mjs";
import { signOutMerchant } from "@/lib/merchant-sign-out";
import { MERCHANT_STATS_POLL_INTERVAL_MS, shouldPollDocument } from "@/lib/polling-policy.mjs";
import { taipeiDateString } from "@/lib/store-hours.mjs";
import StatsDownload from "./stats-download";
import "./stats.css";

type Membership = { tenant_id: string; role: string; tenants: { id: string; name: string; slug: string } | null };
type Stats = { date: string; today: string; summary: DailySummary };
type LoadedStats = Stats & { loadedAt: Date };

function money(value: number) {
  return new Intl.NumberFormat("zh-TW", { style: "currency", currency: "TWD", maximumFractionDigits: 0 }).format(value);
}

function dayLabel(date: string) {
  return new Date(date + "T00:00:00Z").toLocaleDateString("zh-TW", { timeZone: "UTC", month: "long", day: "numeric", weekday: "long" });
}

/** Reads JSON from our API; network failures and non-JSON error pages get a readable message. */
async function fetchJson<T>(url: string) {
  const response = await fetch(url, { cache: "no-store" })
    .catch(() => { throw new Error("連不上網路，請確認連線後再試一次。"); });
  const result = await response.json().catch(() => ({})) as T & { error?: string };
  return { response, result };
}

/** "14:05", or "12月21日 23:58" when the numbers were loaded on an earlier day. */
function updatedLabel(loadedAt: Date) {
  const sameDay = taipeiDateString(loadedAt) === taipeiDateString();
  return loadedAt.toLocaleString("zh-TW", {
    timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hour12: false,
    ...(sameDay ? {} : { month: "long", day: "numeric" } as const),
  });
}

export default function MerchantStatsPage() {
  const router = useRouter();
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [tenantId, setTenantId] = useState("");
  // Empty means "today", so a page left open overnight moves on to the new day.
  const [date, setDate] = useState("");
  const [today, setToday] = useState("");
  const [stats, setStats] = useState<LoadedStats | null>(null);
  // What is being typed in the date field, until it is a date that can be shown.
  const [dateDraft, setDateDraft] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const latestRequest = useRef(0);

  const membership = memberships.find(item => item.tenant_id === tenantId);
  const canView = membership?.role === "owner" || membership?.role === "manager";

  const loadStores = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const { response, result } = await fetchJson<{ memberships?: Membership[] }>("/api/merchant/stats");
      if (response.status === 401) { router.replace("/merchant/login"); return; }
      if (!response.ok || !result.memberships) throw new Error(result.error || "無法讀取店家資料，請稍後再試。");
      const items = result.memberships;
      const first = items.find(item => item.role === "owner" || item.role === "manager") || items[0];
      setMemberships(items);
      setTenantId(first?.tenant_id || "");
      if (!first) setLoading(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "無法讀取店家資料，請稍後再試。");
      setLoading(false);
    }
  }, [router]);

  useEffect(() => { void loadStores(); }, [loadStores]);

  const load = useCallback(async () => {
    // Only the newest request may update the page when days or stores are switched quickly.
    const requestId = ++latestRequest.current;
    if (!tenantId) return;
    if (!canView) { setLoading(false); return; }
    setLoading(true);
    setError("");
    try {
      const query = new URLSearchParams({ tenantId });
      if (date) query.set("date", date);
      const { response, result } = await fetchJson<Partial<Stats>>("/api/merchant/stats?" + query.toString());
      if (response.status === 401) { router.replace("/merchant/login"); return; }
      if (requestId !== latestRequest.current) return;
      if (!response.ok || !result.summary || !result.date || !result.today) throw new Error(result.error || "無法讀取營業統計，請稍後再試。");
      setStats({ date: result.date, today: result.today, summary: result.summary, loadedAt: new Date() });
      setToday(result.today);
    } catch (cause) {
      if (requestId !== latestRequest.current) return;
      // A failed refresh keeps the last numbers with their update time; a new
      // day or store has already been cleared below.
      setError(cause instanceof Error ? cause.message : "無法讀取營業統計，請稍後再試。");
    } finally {
      if (requestId === latestRequest.current) setLoading(false);
    }
  }, [router, tenantId, canView, date]);

  // Another day or store: clear the old numbers so they are never read as the new ones.
  useEffect(() => {
    setStats(null);
    setError("");
    void load();
  }, [load]);

  useEffect(() => {
    const refreshWhenVisible = () => { if (shouldPollDocument(document.visibilityState)) void load(); };
    // Past days rarely change, so only today is refreshed on a timer.
    const interval = date ? undefined : window.setInterval(refreshWhenVisible, MERCHANT_STATS_POLL_INTERVAL_MS);
    window.addEventListener("focus", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [load, date]);

  function chooseDate(next: string) {
    setDateDraft(null);
    // The last response may be from before midnight and a device clock may be
    // behind, so "today" is whichever is later.
    const clock = taipeiDateString();
    setDate(next >= (today > clock ? today : clock) ? "" : next);
  }

  // Typing a year passes through values like 0002-12-22; wait for a usable date.
  function editDate(value: string) {
    if (isValidStatsDate(value) && value <= today) chooseDate(value);
    else setDateDraft(value);
  }

  async function signOut() {
    await signOutMerchant();
    router.replace("/merchant/login"); router.refresh();
  }

  const shownDate = date || today;
  const isToday = Boolean(today) && shownDate === today;
  const summary = stats?.summary;

  return <main className="merchant-stats-shell">
    <header className="merchant-stats-header"><Link href="/" className="merchant-stats-brand">好在有食光 <span>店家管理</span></Link>
      <nav><Link href="/merchant/orders">訂單管理</Link><Link href="/merchant/products">商品管理</Link><Link href="/merchant/modifiers">規格與加購</Link><Link href="/merchant/settings">營業設定</Link><Link href="/merchant/profile">店家資料</Link><Link href="/merchant/qr">點餐 QR Code</Link><Link href="/merchant/members">會員管理</Link><button onClick={signOut}>登出</button></nav></header>
    <section className="merchant-stats-intro"><span>DAILY SALES</span><h1>營業統計</h1><p>每天幾單、賣多少錢、哪道菜賣最好。</p>
      {memberships.length > 1 && <label>管理店家<select value={tenantId} onChange={event => setTenantId(event.target.value)}>{memberships.map(item => item.tenants && <option key={item.tenant_id} value={item.tenant_id}>{item.tenants.name}</option>)}</select></label>}
      {membership?.tenants && <small>目前店家：{membership.tenants.name}</small>}
    </section>
    {tenantId && canView && <section className="stats-toolbar" aria-label="選擇日期">
      <button type="button" disabled={!shownDate} onClick={() => chooseDate(shiftStatsDate(shownDate, -1))}>前一天</button>
      <input type="date" aria-label="統計日期" value={dateDraft ?? shownDate} max={today || undefined} disabled={!today} onChange={event => editDate(event.target.value)} onBlur={() => setDateDraft(null)} />
      <button type="button" disabled={!shownDate || isToday} onClick={() => chooseDate(shiftStatsDate(shownDate, 1))}>後一天</button>
      {!isToday && <button type="button" onClick={() => chooseDate("")}>回到今天</button>}
      <button type="button" className="stats-refresh" disabled={loading} onClick={() => void load()}>{loading ? "更新中…" : "重新整理"}</button>
    </section>}
    {error && <p className="stats-error" role="alert">{error}</p>}
    {summary && stats ? <>
      <h2 className="stats-day">{stats.date === stats.today && stats.date === taipeiDateString() ? "今天 · " : ""}{dayLabel(stats.date)}<small>更新於 {updatedLabel(stats.loadedAt)}</small></h2>
      <section className="stats-cards" aria-label="當日營業數字">
        <div className="stats-card"><span>訂單數</span><strong data-testid="stats-order-count">{summary.orderCount} 筆</strong></div>
        <div className="stats-card is-main"><span>營業額</span><strong data-testid="stats-revenue">{money(summary.revenue)}</strong></div>
        <div className="stats-card"><span>已收款</span><strong data-testid="stats-paid">{money(summary.paidAmount)}</strong></div>
        <div className="stats-card"><span>未收款{summary.unpaidCount > 0 ? `（${summary.unpaidCount} 筆）` : ""}</span><strong data-testid="stats-unpaid">{money(summary.unpaidAmount)}</strong></div>
      </section>
      {summary.storeOrderCount > 0 && <p className="stats-sources" data-testid="stats-sources">營業額裡，店內加單 {summary.storeOrderCount} 筆（{money(summary.storeOrderAmount)}），客人線上點餐 {summary.orderCount - summary.storeOrderCount} 筆（{money(summary.revenue - summary.storeOrderAmount)}）。</p>}
      {(summary.pendingCount > 0 || summary.cancelledCount > 0) && <ul className="stats-excluded">
        {summary.pendingCount > 0 && <li>還有 {summary.pendingCount} 筆待接單（{money(summary.pendingAmount)}），接單後才會算進來{summary.pendingPaidCount > 0 ? `；其中 ${summary.pendingPaidCount} 筆已標記付款（${money(summary.pendingPaidAmount)}），也還沒算進已收款` : ""}。</li>}
        {summary.cancelledCount > 0 && <li>已取消 {summary.cancelledCount} 筆，不列入計算。</li>}
        {summary.cancelledPaidCount > 0 && <li className="is-warning">其中 {summary.cancelledPaidCount} 筆已取消的訂單仍標記「已付款」（{money(summary.cancelledPaidAmount)}），請確認是否已退款給顧客。</li>}
      </ul>}
      <section className="stats-dishes">
        <div className="stats-dishes-heading"><h2>熱賣菜色</h2><span>依賣出份數排序</span></div>
        {summary.dishes.length === 0 ? <p className="stats-dishes-empty">這天還沒有賣出的餐點。</p> :
          <ol>{summary.dishes.map((dish, index) => <li key={dish.key}><span className="stats-rank">{index + 1}</span><span className="stats-dish-name">{dish.name}</span><span className="stats-dish-quantity">{dish.quantity} 份</span><strong>{money(dish.amount)}</strong></li>)}</ol>}
      </section>
      <p className="stats-footnote">以下單的日期計算（台灣時間 0 點到 24 點）。營業額包含線上點餐與店內加單中，已接單、製作中、可取餐與已完成的訂單，不論是否已付款；菜色金額含加購。已收款依訂單管理的「標記已付款」計算，僅供店內對帳。</p>
    </> : loading ? <div className="stats-empty">正在載入…</div>
      : error ? (!tenantId && <button type="button" className="stats-retry" onClick={() => void loadStores()}>重試</button>)
        : !tenantId ? <div className="stats-empty">目前帳號尚未加入任何店家。</div>
          : !canView ? <div className="stats-empty">只有店家負責人及管理者可以查看營業統計。</div> : null}
    {canView && today && <StatsDownload key={tenantId} tenantId={tenantId} today={today} />}
  </main>;
}
