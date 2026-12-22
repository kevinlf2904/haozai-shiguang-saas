"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import LineNote from "@/app/_components/line-note";
import ModifierDialog from "@/app/_components/modifier-dialog";
import {
  addToCart, MAX_QUANTITY, orderItems, refreshCart, selectionSummary, setLineNote, splitLine, type CartLine, type CartSelection, type MenuItem, type ModifierGroup,
} from "@/lib/cart.mjs";
import type { StoreOrderSource } from "@/lib/merchant-order.mjs";
import { shouldPollDocument } from "@/lib/polling-policy.mjs";
import "../orders.css";
import "./new-order.css";

type Membership = { tenant_id: string; tenants: { id: string; name: string; slug: string } | null };
type Category = { id: string; name: string };
type Menu = { categories: Category[]; items: MenuItem[]; itemNotes: boolean };
type Created = { order_number: number; total: number };

const money = (value: number) => "NT$" + Math.round(value).toLocaleString("zh-TW");
const emptyForm = {
  source: "walk_in" as StoreOrderSource, fulfillment: "takeaway" as "takeaway" | "dine_in",
  customerName: "", customerPhone: "", tableLabel: "", pickupTime: "", note: "", isPaid: false, isCompleted: false,
};

async function fetchJson<T>(url: string) {
  const response = await fetch(url, { cache: "no-store" })
    .catch(() => { throw new Error("連不上網路，請確認連線後再試一次。"); });
  const result = await response.json().catch(() => ({})) as T & { error?: string };
  return { response, result };
}

export default function NewMerchantOrderPage() {
  const router = useRouter();
  const [stores, setStores] = useState<Membership[]>([]);
  const [tenantId, setTenantId] = useState("");
  const [menu, setMenu] = useState<Menu | null>(null);
  const [category, setCategory] = useState("");
  const [cart, setCart] = useState<CartLine[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [selected, setSelected] = useState<MenuItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [menuError, setMenuError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // A send without a clear answer: the order may exist, so the same request is
  // repeated unchanged until it is known. Nothing can be edited meanwhile.
  const [unconfirmed, setUnconfirmed] = useState<{ key: string; body: string } | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const latestMenuRequest = useRef(0);

  const store = stores.find(item => item.tenant_id === tenantId)?.tenants;
  const slug = store?.slug;
  const locked = submitting || unconfirmed !== null;

  const loadStores = useCallback(async () => {
    setLoading(true); setError("");
    try {
      const { response, result } = await fetchJson<{ memberships?: Membership[] }>("/api/merchant/products");
      if (response.status === 401) { router.replace("/merchant/login"); return; }
      if (!response.ok || !result.memberships) throw new Error(result.error || "無法讀取店家資料，請稍後再試。");
      setStores(result.memberships);
      setTenantId(result.memberships[0]?.tenant_id || "");
      if (!result.memberships.length) setLoading(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "無法讀取店家資料，請稍後再試。");
      setLoading(false);
    }
  }, [router]);

  // The same menu customers see: live prices, options and 今日售完.
  const loadMenu = useCallback(async () => {
    // Only the newest request may fill the page when stores are switched quickly.
    const requestId = ++latestMenuRequest.current;
    if (!slug) return;
    setLoading(true);
    try {
      const { response, result } = await fetchJson<{
        categories?: Category[]; products?: Omit<MenuItem, "modifierGroups">[]; modifierGroupsByProduct?: Record<string, ModifierGroup[]>; itemNotes?: boolean;
      }>("/api/store-settings?slug=" + encodeURIComponent(slug));
      if (requestId !== latestMenuRequest.current) return;
      if (response.status === 404) throw new Error("店家通過平台審核後才能加單。");
      if (!response.ok || !result.products) throw new Error(result.error || "無法讀取菜單，請稍後再試。");
      const items: MenuItem[] = result.products.map(product => ({ ...product, modifierGroups: result.modifierGroupsByProduct?.[product.id] || [] }));
      const categories = result.categories || [];
      setMenu({ categories, items, itemNotes: Boolean(result.itemNotes) });
      setMenuError("");
      setCategory(current => categories.some(item => item.id === current) ? current : categories[0]?.id || "");
      setCart(current => refreshCart(current, items));
      setSelected(current => current ? items.find(item => item.id === current.id) ?? null : null);
    } catch (cause) {
      if (requestId === latestMenuRequest.current) setMenuError(cause instanceof Error ? cause.message : "無法讀取菜單，請稍後再試。");
    } finally {
      if (requestId === latestMenuRequest.current) setLoading(false);
    }
  }, [slug]);

  useEffect(() => { void loadStores(); }, [loadStores]);
  // Prices or 今日售完 may have changed while this page was in the background.
  useEffect(() => {
    void loadMenu();
    const refreshWhenVisible = () => { if (shouldPollDocument(document.visibilityState)) void loadMenu(); };
    window.addEventListener("focus", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      window.removeEventListener("focus", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [loadMenu]);

  const count = cart.reduce((sum, line) => sum + line.quantity, 0);
  const total = useMemo(() => cart.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0), [cart]);
  const blocked = cart.some(line => line.invalid);

  function chooseStore(next: string) {
    setTenantId(next); setMenu(null); setCart([]); setError(""); setMenuError("");
  }

  function update(change: Partial<typeof emptyForm>) {
    setForm(current => ({ ...current, ...change }));
  }

  function addDish(item: MenuItem, selections: CartSelection[]) {
    if (locked) return;
    setCreated(null);
    setCart(current => addToCart(current, item, selections));
  }

  function changeQuantity(key: string, delta: number) {
    setCart(current => current
      .map(line => line.key === key ? { ...line, quantity: Math.min(MAX_QUANTITY, line.quantity + delta) } : line)
      .filter(line => line.quantity > 0));
  }

  async function send(key: string, body: string) {
    setSubmitting(true); setError("");
    let answered = false;
    try {
      const response = await fetch("/api/merchant/orders/manual", {
        method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key }, body,
      }).catch(() => { throw new Error("連不上網路，還不確定有沒有加進去。"); });
      const result = await response.json().catch(() => ({})) as { order?: Created; error?: string };
      // Losing access says nothing about an earlier send of the same order.
      if (unconfirmed && (response.status === 401 || response.status === 403)) {
        throw new Error("登入已經過期，還不確定剛才那筆有沒有加進去。請另開分頁登入，在訂單管理確認後再回來。");
      }
      // Any other 4xx from our API means the order was not created. A 5xx, or a 4xx
      // from the hosting layer (no message of ours), may follow one that was.
      answered = response.ok ? Boolean(result.order)
        : response.status < 500 && response.status !== 408 && typeof result.error === "string";
      if (response.status === 401) { router.replace("/merchant/login"); return; }
      if (response.status === 409) void loadMenu();
      if (!response.ok || !result.order) throw new Error(result.error || "還不確定有沒有加進去。");
      setCreated(result.order);
      setCart([]);
      window.scrollTo({ top: 0, behavior: "smooth" });
      setForm(current => ({ ...emptyForm, source: current.source, fulfillment: current.fulfillment }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "加單失敗，請稍後再試。");
    } finally {
      setUnconfirmed(answered ? null : { key, body });
      setSubmitting(false);
    }
  }

  function submit() {
    if (unconfirmed) return void send(unconfirmed.key, unconfirmed.body);
    if (!cart.length) return setError("請先選擇餐點。");
    if (blocked) return setError("有餐點已售完或規格有變動，請先移除再送出。");
    void send(crypto.randomUUID(), JSON.stringify({ tenantId, ...form, items: orderItems(cart) }));
  }

  const visibleItems = menu?.items.filter(item => item.category_id === category) || [];

  return <main className="merchant-orders-shell new-order-shell">
    <header className="merchant-orders-header">
      <Link href="/" className="merchant-orders-brand">好在有食光 <span>店家管理</span></Link>
      <div><Link className="refresh-button" href="/merchant/orders">回訂單管理</Link></div>
    </header>
    <section className="merchant-orders-intro"><div><span className="merchant-orders-kicker">ADD AN ORDER</span><h1>店內加單</h1><p>電話或現場點的餐在這裡輸入，會直接列為「已接單」，也會算進營業統計。</p></div>
      {stores.length > 1 && <label className="new-order-store">加到哪一家店<select value={tenantId} disabled={locked} onChange={event => chooseStore(event.target.value)}>{stores.map(item => item.tenants && <option key={item.tenant_id} value={item.tenant_id}>{item.tenants.name}</option>)}</select></label>}
    </section>
    {created && <div className="new-order-created" role="status"><strong>已加單 #{created.order_number}，共 {money(created.total)}</strong><Link href="/merchant/orders">回訂單管理</Link></div>}
    {!menu ? <div className="orders-empty">{loading ? "正在載入菜單…" : <><strong>{menuError || error || "目前帳號尚未加入任何店家。"}</strong><button type="button" className="new-order-retry" onClick={() => void (slug ? loadMenu() : loadStores())}>重試</button></>}</div> :
      <div className="new-order-layout">
        <section aria-label="選擇餐點">
          <nav className="order-filters" aria-label="菜單分類">{menu.categories.map(item => <button key={item.id} type="button" className={item.id === category ? "active" : ""} onClick={() => setCategory(item.id)}>{item.name}</button>)}</nav>
          <ul className="new-order-menu">{visibleItems.map(item => <li key={item.id}>
            <button type="button" disabled={locked || item.sold_out_today} aria-label={"加入" + item.name} onClick={() => item.modifierGroups.length ? setSelected(item) : addDish(item, [])}>
              <span>{item.name}{item.sold_out_today ? <small className="is-sold-out">今日售完</small> : item.modifierGroups.length > 0 && <small>選規格</small>}</span><strong>{money(item.price)}</strong>
            </button></li>)}</ul>
        </section>
        <section className="new-order-panel" id="new-order-panel" aria-label="這筆訂單">
          <h2>這筆訂單 <span>{count} 份</span></h2>
          {cart.length === 0 ? <p className="new-order-empty">從菜單點選餐點。</p> : <ul className="new-order-lines">{cart.map(line => <li key={line.key}>
            <div><strong>{line.item.name}</strong>{selectionSummary(line.item, line.selections) && <small>{selectionSummary(line.item, line.selections)}</small>}{!unconfirmed && line.invalid && <small className="is-warning">{line.soldOut ? "今日已售完，請移除" : "規格已更新，請移除後重選"}</small>}<span>{money(line.unitPrice * line.quantity)}</span>{(menu.itemNotes || line.note) && <LineNote line={line} lineCount={cart.length} disabled={locked} onChange={value => setCart(current => setLineNote(current, line.key, value))} onSplit={() => setCart(current => splitLine(current, line.key))} />}</div>
            <div className="new-order-quantity"><button type="button" disabled={locked} aria-label={"減少" + line.item.name} onClick={() => changeQuantity(line.key, -1)}>−</button><b>{line.quantity}</b><button type="button" disabled={locked || line.invalid || line.quantity >= MAX_QUANTITY} aria-label={"增加" + line.item.name} onClick={() => changeQuantity(line.key, 1)}>＋</button></div>
          </li>)}</ul>}
          <fieldset className="new-order-form" disabled={locked}>
            <div className="new-order-choice" role="group" aria-label="怎麼點的">{(["walk_in", "phone"] as const).map(value => <button key={value} type="button" aria-pressed={form.source === value} onClick={() => update({ source: value })}>{value === "phone" ? "電話點餐" : "現場點餐"}</button>)}</div>
            <div className="new-order-choice" role="group" aria-label="取餐方式">{(["takeaway", "dine_in"] as const).map(value => <button key={value} type="button" aria-pressed={form.fulfillment === value} onClick={() => update({ fulfillment: value })}>{value === "takeaway" ? "外帶" : "內用"}</button>)}</div>
            {form.fulfillment === "dine_in" && <label>桌號（選填）<input maxLength={20} value={form.tableLabel} onChange={event => update({ tableLabel: event.target.value })} /></label>}
            {form.fulfillment === "takeaway" && !form.isCompleted && <label>今天幾點來拿（選填，空白就是盡快）<input type="time" value={form.pickupTime} onChange={event => update({ pickupTime: event.target.value })} /></label>}
            <label>稱呼（選填）<input maxLength={60} value={form.customerName} onChange={event => update({ customerName: event.target.value })} placeholder={form.source === "phone" ? "例如：王小姐" : ""} /></label>
            <label>電話（選填）<input inputMode="tel" maxLength={30} value={form.customerPhone} onChange={event => update({ customerPhone: event.target.value })} /></label>
            <label>{menu.itemNotes ? "整張訂單的備註（選填）" : "備註（選填）"}<textarea rows={2} maxLength={500} value={form.note} onChange={event => update({ note: event.target.value })} /></label>
            <label className="new-order-check"><input type="checkbox" checked={form.isPaid} onChange={event => update({ isPaid: event.target.checked })} />已經收款</label>
            <label className="new-order-check"><input type="checkbox" checked={form.isCompleted} onChange={event => update({ isCompleted: event.target.checked })} />餐點已經給客人（直接列為已完成）</label>
          </fieldset>
          <div className="new-order-total"><span>合計</span><strong>{money(total)}</strong></div>
          {menuError && <p className="merchant-orders-error" role="status">菜單沒有更新到最新：{menuError}</p>}
          {error && <p className="merchant-orders-error" role="alert">{error}</p>}
          {unconfirmed && !submitting && <p className="new-order-unconfirmed" role="status">這筆可能已經加進去了。請按「再確認一次」，不會重複加單。</p>}
          <button type="button" className="new-order-submit" disabled={submitting || (!unconfirmed && (!cart.length || blocked))} onClick={submit}>{submitting ? "正在加單…" : unconfirmed ? "再確認一次" : "送出加單"}</button>
        </section>
      </div>}
    {count > 0 && <a className="new-order-jump" href="#new-order-panel">{count} 份 · {money(total)}<b>看訂單 ↓</b></a>}
    {selected && <ModifierDialog key={selected.id} item={selected} disabled={locked} addLabel="加入訂單" onClose={() => setSelected(null)} onAdd={selections => { addDish(selected, selections); setSelected(null); }} />}
  </main>;
}
