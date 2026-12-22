"use client";

import { useCallback, useEffect, useState } from "react";
import { shouldPollDocument } from "@/lib/polling-policy.mjs";
import { isWithinBusinessHours } from "@/lib/store-hours.mjs";

type Role = "owner" | "manager" | "staff";
type Membership = { tenant_id: string; role: Role; tenants: { id: string; name: string; status?: string | null } | null };
type Settings = {
  is_accepting_orders: boolean;
  weekly_hours: Record<string, { open: string; close: string }[]>;
  closed_dates: string[];
};
type StoreIntake = { tenantId: string; name: string; canManage: boolean; settings: Settings };

const REFRESH_MS = 60_000;

// One-tap pause/resume on the order screen the owner keeps open. Outside the
// saved business hours the database already refuses orders on its own; this
// panel only shows that and offers the manual switch for busy moments.
export default function OrderIntakeControl() {
  const [stores, setStores] = useState<StoreIntake[]>([]);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      const first = await fetch("/api/merchant/settings", { cache: "no-store" });
      if (!first.ok) return;
      const { memberships = [] } = await first.json() as { memberships?: Membership[] };
      const active = memberships.filter(item => item.tenants && (item.tenants.status ?? "active") === "active");
      const loaded = await Promise.all(active.map(async item => {
        const response = await fetch("/api/merchant/settings?tenantId=" + encodeURIComponent(item.tenant_id), { cache: "no-store" });
        if (!response.ok) return null;
        const result = await response.json() as { settings?: Settings; canManage?: boolean };
        if (!result.settings) return null;
        return {
          tenantId: item.tenant_id, name: item.tenants?.name || "", canManage: Boolean(result.canManage),
          settings: { ...result.settings, weekly_hours: result.settings.weekly_hours || {}, closed_dates: result.settings.closed_dates || [] },
        } satisfies StoreIntake;
      }));
      setStores(loaded.filter((store): store is StoreIntake => store !== null));
      setNow(Date.now());
    } catch {
      // Keep the last known state; the order list itself shows connection errors.
    }
  }, []);

  useEffect(() => {
    void load();
    const refresh = () => { if (shouldPollDocument(document.visibilityState)) void load(); };
    const timer = window.setInterval(refresh, REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", refresh); };
  }, [load]);

  async function toggle(store: StoreIntake) {
    const next = !store.settings.is_accepting_orders;
    setBusyId(store.tenantId); setError("");
    try {
      const response = await fetch("/api/merchant/settings", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId: store.tenantId, isAcceptingOrders: next }),
      });
      const result = await response.json().catch(() => ({})) as { settings?: Settings; error?: string };
      if (!response.ok || !result.settings) throw new Error(result.error || "更新接單狀態失敗。");
      const saved = result.settings;
      setStores(current => current.map(item => item.tenantId === store.tenantId
        ? { ...item, settings: { ...item.settings, is_accepting_orders: saved.is_accepting_orders } } : item));
      setNow(Date.now());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "更新接單狀態失敗。");
    } finally { setBusyId(""); }
  }

  if (!stores.length) return null;

  return <section className="order-intake" aria-label="線上接單開關">
    {stores.map(store => {
      const accepting = store.settings.is_accepting_orders;
      const inHours = isWithinBusinessHours(store.settings, new Date(now));
      const state = !accepting ? "paused" : inHours ? "open" : "after-hours";
      return <div className={"order-intake-row is-" + state} key={store.tenantId}>
        <div className="order-intake-text">
          <strong>{state === "paused" ? "已暫停線上接單" : state === "open" ? "線上接單中" : "現在不是營業時間"}</strong>
          <span>{stores.length > 1 ? store.name + " · " : ""}{state === "paused"
            ? "客人現在不能下單，按「恢復接單」才會重新開放。"
            : state === "open"
              ? "忙不過來時可以先暫停，客人會看到暫停接單。"
              : "系統已自動停止點餐，到下一個營業時段會自動開放。"}</span>
        </div>
        {store.canManage && <button type="button" className={accepting ? "order-intake-pause" : "order-intake-resume"}
          disabled={busyId === store.tenantId} onClick={() => void toggle(store)}>
          {busyId === store.tenantId ? "更新中…" : accepting ? "暫停接單" : "恢復接單"}
        </button>}
      </div>;
    })}
    {error && <p className="order-intake-error" role="alert">{error}</p>}
  </section>;
}
