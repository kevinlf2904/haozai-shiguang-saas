"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { shouldPollDocument, STOREFRONT_POLL_INTERVAL_MS } from "@/lib/polling-policy.mjs";
import { LEGAL_PAGES_DRAFT } from "@/lib/legal";
import { tableLabelFromSearch } from "@/lib/store-qr.mjs";
import { isStoreOpenAt } from "@/lib/store-hours.mjs";
import { formatPickupTime, isPickupTimeAllowed, pickupTimeOptions } from "@/lib/pickup-time.mjs";
import {
  addToCart, CART_MAX_AGE_MS, LAST_ORDER_MAX_AGE_MS, MAX_QUANTITY, orderItems, parseSavedCart, pruneSavedCart, rebuildCart, rebuildNotice, refreshCart,
  selectionsAreValid, selectionSummary, serializeCart, setLineNote, splitLine, type CartLine, type CartSelection, type MenuItem, type ModifierGroup, type SavedLine,
} from "@/lib/cart.mjs";
import { readStored, writeStored } from "@/lib/browser-storage";
import LineNote from "@/app/_components/line-note";
import ModifierDialog from "@/app/_components/modifier-dialog";
import "./storefront.css";

type StoreCategory = { id: string; name: string; sort_order: number; is_active: boolean };
type StoreTenant = { id: string; name: string; slug: string; phone: string | null; address: string | null; area_label?: string | null; tagline?: string | null };
type StoreSettings = { is_accepting_orders: boolean; prep_time_minutes: number; weekly_hours: Record<string, { open: string; close: string }[]>; closed_dates: string[]; pickup_interval_minutes?: number | null };
type ConfirmedOrder = { order_number: number; total: number; tracking_token: string; requested_pickup_at?: string | null };

const money = (value: number) => "NT$" + Math.round(value).toLocaleString("zh-TW");
const savedCartKey = (slug: string) => "haoshiguang_cart:" + slug;
const lastOrderKey = (slug: string) => "haoshiguang_last_order:" + slug;
const sendingKey = (slug: string) => "haoshiguang_checkout_sending:" + slug;

const idempotencyStorageKey = (slug: string) => "haoshiguang_checkout_idempotency:" + slug;

/** True when an order sent from this browser never got a clear answer. */
function hasUnansweredOrder(slug: string) {
  const sentAt = Number(readStored(sendingKey(slug)));
  return sentAt > 0 && Date.now() - sentAt < CART_MAX_AGE_MS;
}

function DishArt({ photoUrl, category }: { photoUrl?: string | null; category: string }) {
  const [failedUrl, setFailedUrl] = useState("");
  if (photoUrl && photoUrl !== failedUrl) {
    return <div className="dish-art has-photo" aria-hidden="true">
      {/* Already resized before upload; next/image would add a paid resizing step. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={photoUrl} alt="" loading="lazy" decoding="async" onError={() => setFailedUrl(photoUrl)} />
    </div>;
  }
  return <div className="dish-art" aria-hidden="true"><span>{category === "小菜" ? "🥢" : category.includes("飯") ? "🍚" : "🍜"}</span></div>;
}

export default function StorefrontPage() {
  const params = useParams<{ slug: string }>();
  const [categories, setCategories] = useState<StoreCategory[]>([]);
  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);
  const [tenant, setTenant] = useState<StoreTenant | null>(null);
  const [activeCategory, setActiveCategory] = useState("");
  const [cart, setCart] = useState<CartLine[]>([]);
  const [fulfillment, setFulfillment] = useState<"takeaway" | "dine_in">("takeaway");
  const [tableLabel, setTableLabel] = useState("");
  const [scannedTable, setScannedTable] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [note, setNote] = useState("");
  // Empty means 盡快 (as soon as possible).
  const [pickupAt, setPickupAt] = useState("");
  const [showCart, setShowCart] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState("");
  // A checkout that ended without a clear answer (connection lost, 5xx): its order
  // may already exist, so exactly the same request is sent again until it is known.
  const [unconfirmed, setUnconfirmed] = useState<{ key: string; body: string; cart: CartLine[] } | null>(null);
  // Nothing can be edited meanwhile; a changed order would become a second one.
  const locked = submitting || unconfirmed !== null;
  const [checkoutError, setCheckoutError] = useState("");
  const [confirmedOrder, setConfirmedOrder] = useState<ConfirmedOrder | null>(null);
  // False until the database can store a note for each dish.
  const [itemNotes, setItemNotes] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [storeSettings, setStoreSettings] = useState<StoreSettings | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [settingsError, setSettingsError] = useState(false);
  const [clockNow, setClockNow] = useState(() => Date.now());
  const [selectedProduct, setSelectedProduct] = useState<MenuItem | null>(null);
  // Store whose saved cart has been read; until then it must not be overwritten.
  const [restoredSlug, setRestoredSlug] = useState("");
  const cartRestored = restoredSlug === params.slug;
  const [cartNotice, setCartNotice] = useState("");
  const [lastOrder, setLastOrder] = useState<SavedLine[]>([]);
  // The page was closed or reloaded while an order was being sent: it may exist.
  const [interrupted, setInterrupted] = useState(false);
  const cartPanelRef = useRef<HTMLElement>(null);
  // The saved cart as this tab last wrote or read it; anything else came from another tab.
  const savedCartText = useRef<string | null>(null);
  // The "being sent" mark this tab left; when it changes, another tab settled the order.
  const sentMark = useRef<string | null>(null);
  const followStorageRef = useRef<() => void>(() => {});
  const refreshStorefrontRef = useRef<() => Promise<void>>(async () => {});

  useEffect(() => {
    const timer = window.setInterval(() => setClockNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const savedKey = readStored(idempotencyStorageKey(params.slug), "sessionStorage");
    if (savedKey) setIdempotencyKey(savedKey);
    const remembered = parseSavedCart(readStored(lastOrderKey(params.slug)), LAST_ORDER_MAX_AGE_MS);
    setLastOrder(remembered);
    // Too old to offer again, so it should not stay behind either.
    if (!remembered.length) writeStored(lastOrderKey(params.slug), null);
    setInterrupted(hasUnansweredOrder(params.slug));
  }, [params.slug]);

  // Another tab of this store (scanning the table code again opens one) changed the
  // cart or is sending an order: follow it instead of ordering the same food twice.
  useEffect(() => {
    const follow = () => followStorageRef.current();
    window.addEventListener("storage", follow);
    // A phone may not deliver storage events to a tab that was in the background.
    window.addEventListener("focus", follow);
    document.addEventListener("visibilitychange", follow);
    return () => {
      window.removeEventListener("storage", follow);
      window.removeEventListener("focus", follow);
      document.removeEventListener("visibilitychange", follow);
    };
  }, []);

  // A table's printed QR Code opens this page with ?table=…: start as a dine-in order for it.
  useEffect(() => {
    const label = tableLabelFromSearch(window.location.search);
    if (!label) return;
    setScannedTable(label);
    setTableLabel(label);
    setFulfillment("dine_in");
  }, [params.slug]);

  useEffect(() => {
    let active = true;
    let hasLoaded = false;
    let restored = false;
    const refreshStorefront = async () => {
      try {
        const response = await fetch("/api/store-settings?slug=" + encodeURIComponent(params.slug), { cache: "no-store" });
        const result = await response.json() as {
          tenant?: StoreTenant; settings?: StoreSettings; categories?: StoreCategory[]; products?: Omit<MenuItem, "modifierGroups">[];
          modifierGroupsByProduct?: Record<string, ModifierGroup[]>; itemNotes?: boolean; announcement?: string;
        };
        if (!response.ok || !result.settings || !result.tenant) throw new Error("storefront_unavailable");
        if (!active) return;
        const nextCategories = result.categories || [];
        const nextProducts: MenuItem[] = (result.products || []).map(product => ({
          ...product, modifierGroups: result.modifierGroupsByProduct?.[product.id] || [],
        }));
        setTenant(result.tenant);
        setStoreSettings(result.settings);
        setItemNotes(Boolean(result.itemNotes));
        setAnnouncement(result.announcement || "");
        setCategories(nextCategories);
        setMenuItems(nextProducts);
        // Keep an open options dialog in step with the latest menu (e.g. a dish just sold out).
        setSelectedProduct(current => current ? nextProducts.find(product => product.id === current.id) ?? null : null);
        setActiveCategory(current => nextCategories.some(category => category.id === current) ? current : nextCategories[0]?.id || "");
        const cartKey = savedCartKey(params.slug);
        if (restored) followStorageRef.current();
        const text = readStored(cartKey);
        if (restored) {
          setCart(current => refreshCart(current, nextProducts));
          const pruned = pruneSavedCart(text, nextProducts);
          if (text === savedCartText.current && pruned !== text) {
            writeStored(cartKey, pruned);
            savedCartText.current = readStored(cartKey);
          }
        } else {
          restored = true;
          const saved = rebuildCart(parseSavedCart(text, CART_MAX_AGE_MS), nextProducts);
          const notice = rebuildNotice(saved);
          // Once told, the customer is not told again after the next reload.
          if (notice) writeStored(cartKey, saved.lines.length ? serializeCart(saved.lines) : null);
          savedCartText.current = readStored(cartKey);
          setCart(saved.lines);
          setCartNotice(notice);
          setRestoredSlug(params.slug);
        }
        setSettingsError(false);
      } catch {
        if (active && !hasLoaded) setSettingsError(true);
      } finally {
        if (active) { hasLoaded = true; setSettingsLoading(false); }
      }
    };
    refreshStorefrontRef.current = refreshStorefront;
    const refreshWhenVisible = () => { if (shouldPollDocument(document.visibilityState)) void refreshStorefront(); };
    void refreshStorefront();
    const interval = window.setInterval(refreshWhenVisible, STOREFRONT_POLL_INTERVAL_MS);
    window.addEventListener("focus", refreshWhenVisible);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      active = false; window.clearInterval(interval);
      window.removeEventListener("focus", refreshWhenVisible);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, [params.slug]);

  const isOpenNow = useMemo(() => isStoreOpenAt(storeSettings, new Date(clockNow)), [storeSettings, clockNow]);

  const pickupOptions = useMemo(() => pickupTimeOptions(storeSettings, new Date(clockNow)), [storeSettings, clockNow]);
  const pickupUnavailable = fulfillment === "takeaway" && pickupAt !== "" && !unconfirmed && !isPickupTimeAllowed(storeSettings, pickupAt, new Date(clockNow));

  const visibleItems = menuItems.filter(item => item.category_id === activeCategory);
  const activeCategoryName = categories.find(category => category.id === activeCategory)?.name || "";
  const count = cart.reduce((sum, line) => sum + line.quantity, 0);
  const subtotal = useMemo(() => cart.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0), [cart]);
  // What 「再點一次」 would bring back, named from today's menu.
  const reorder = useMemo(() => rebuildCart(lastOrder, menuItems, { onlyOrderable: true }), [lastOrder, menuItems]);
  const showReorder = cartRestored && cart.length === 0 && lastOrder.length > 0 && !confirmedOrder && !locked && !interrupted;

  function invalidateCheckoutAttempt() {
    if (!idempotencyKey) return;
    setIdempotencyKey("");
    writeStored(idempotencyStorageKey(params.slug), null, "sessionStorage");
  }

  /**
   * The customer's own change: shown, and kept through a reload. Name, phone, table
   * and the note for the whole order are never saved. Written here rather than in an effect, so it also
   * happens when the customer has already left the page.
   */
  function changeCart(lines: CartLine[]) {
    setCart(lines);
    writeStored(savedCartKey(params.slug), lines.length ? serializeCart(lines) : null);
    savedCartText.current = readStored(savedCartKey(params.slug));
  }

  /** Another tab answered for the order this tab is sending or still asking about. */
  function settledElsewhere() {
    return sentMark.current !== null && readStored(sendingKey(params.slug)) !== sentMark.current;
  }

  /** This tab knows how its order ended. A mark left by another tab is not ours to remove. */
  function clearSentMark() {
    if (!settledElsewhere()) writeStored(sendingKey(params.slug), null);
    sentMark.current = null;
  }

  /** Shows what is saved now, unless this tab's own order is still open. */
  function followStorage(settled = !submitting && unconfirmed !== null && settledElsewhere()) {
    if (locked && !settled) return;
    if (settled) {
      sentMark.current = null;
      setUnconfirmed(null);
      setCheckoutError("剛才那筆訂單已經在另一個分頁處理。購物車裡如果還有餐點，就是還沒送出。");
    }
    setInterrupted(hasUnansweredOrder(params.slug));
    const text = readStored(savedCartKey(params.slug));
    if (text === savedCartText.current || !menuItems.length) return;
    savedCartText.current = text;
    setIdempotencyKey("");
    writeStored(idempotencyStorageKey(params.slug), null, "sessionStorage");
    setCart(rebuildCart(parseSavedCart(text, CART_MAX_AGE_MS), menuItems).lines);
  }
  followStorageRef.current = () => followStorage();

  function addConfigured(item: MenuItem, selections: CartSelection[]) {
    if (locked || item.sold_out_today) return;
    if (!selectionsAreValid(item, selections)) return;
    invalidateCheckoutAttempt();
    changeCart(addToCart(cart, item, selections));
  }

  function orderAgain() {
    if (locked) return;
    invalidateCheckoutAttempt();
    changeCart(reorder.lines);
    const notice = rebuildNotice(reorder, { onlyOrderable: true });
    setCartNotice(notice);
    setShowCart(true);
    // On a phone the cart sits below the whole menu. Stay here when there is
    // something to read first; the notice appears where the button was.
    if (!notice && window.matchMedia("(max-width: 680px)").matches) {
      window.setTimeout(() => cartPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
    }
  }

  function forgetLastOrder() {
    writeStored(lastOrderKey(params.slug), null);
    setLastOrder([]);
  }

  /** The customer asked the store whether the interrupted order exists. */
  function settleInterrupted(orderExists: boolean) {
    invalidateCheckoutAttempt();
    if (orderExists) {
      // These dishes are already ordered: empty the cart so they are not sent again.
      // The saved text also covers a menu that has not loaded yet.
      const ordered = readStored(savedCartKey(params.slug));
      if (parseSavedCart(ordered, CART_MAX_AGE_MS).length) rememberLastOrder(ordered);
      changeCart([]);
      setCartNotice("");
    }
    // Last, so a tab waiting for this mark finds the cart already up to date.
    writeStored(sendingKey(params.slug), null);
    // The answer may have arrived meanwhile and emptied the saved cart.
    followStorage();
  }

  /** Dishes and options only, for 「再點一次」 on this device. */
  function rememberLastOrder(text: string | null) {
    writeStored(lastOrderKey(params.slug), text);
    setLastOrder(parseSavedCart(text, LAST_ORDER_MAX_AGE_MS));
  }

  function add(item: MenuItem) {
    if (item.sold_out_today) return;
    if (item.modifierGroups.length) {
      setSelectedProduct(item);
      return;
    }
    addConfigured(item, []);
  }

  async function submitOrder() {
    setCheckoutError("");
    // No checks here for a repeat: the database returns the existing order, or
    // applies its own checks when there is none.
    if (unconfirmed && settledElsewhere()) return followStorage(true);
    if (unconfirmed) return sendOrder(unconfirmed.key, unconfirmed.body, unconfirmed.cart);
    // Another tab may have sent an order since this page was opened.
    if (interrupted || hasUnansweredOrder(params.slug)) return setInterrupted(true);
    if (readStored(savedCartKey(params.slug)) !== savedCartText.current) {
      followStorage();
      return setCheckoutError("購物車已經在另一個分頁更新，請確認後再送出。");
    }
    if (settingsLoading || settingsError || !isOpenNow) return setCheckoutError("店家目前未開放線上接單，請稍後再試。");
    if (cart.length === 0) return setCheckoutError("請先選擇餐點。");
    if (cart.some(line => line.soldOut)) return setCheckoutError("購物車裡有餐點今天已售完，請先移除再送出。");
    if (cart.some(line => line.invalid || !selectionsAreValid(line.item, line.selections))) return setCheckoutError("購物車中的商品規格已變更，請重新選擇。");
    if (!customerName.trim() || !customerPhone.trim()) return setCheckoutError("請填寫稱呼及聯絡電話。");
    if (fulfillment === "dine_in" && !tableLabel.trim()) return setCheckoutError("內用請填寫桌號。");
    // Checked against the current clock, not the 15-second tick used for display.
    if (fulfillment === "takeaway" && pickupAt && !isPickupTimeAllowed(storeSettings, pickupAt)) {
      setClockNow(Date.now());
      return setCheckoutError("這個取餐時間已無法選擇，請重新選擇取餐時間。");
    }
    return sendOrder(idempotencyKey || crypto.randomUUID(), JSON.stringify({
      storeSlug: params.slug, customerName, customerPhone, fulfillment, tableLabel, note,
      ...(fulfillment === "takeaway" && pickupAt ? { pickupAt } : {}),
      items: orderItems(cart),
    }), cart);
  }

  async function sendOrder(requestKey: string, body: string, sentCart: CartLine[]) {
    setSubmitting(true);
    let answered = false;
    try {
      setIdempotencyKey(requestKey);
      writeStored(idempotencyStorageKey(params.slug), requestKey, "sessionStorage");
      writeStored(sendingKey(params.slug), String(Date.now()));
      sentMark.current = readStored(sendingKey(params.slug));
      const response = await fetch("/api/orders", {
        method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": requestKey }, body,
      }).catch(() => { throw new Error("網路連線異常，請稍後再試。"); });
      const result = await response.json().catch(() => ({})) as { order?: ConfirmedOrder; error?: string };
      // A 4xx from our API means there is no such order; 5xx can follow an order that
      // was created. A 4xx from the hosting layer (no message of ours) says nothing.
      answered = response.status >= 400 && response.status < 500 && typeof result.error === "string"
        && ![401, 403, 408].includes(response.status);
      if (answered) { setUnconfirmed(null); clearSentMark(); }
      // 409 means the menu or hours changed (e.g. a dish just sold out): reload now
      // so the cart marks the affected line instead of waiting for the next poll.
      if (response.status === 409) void refreshStorefrontRef.current();
      if (!response.ok || !result.order) throw new Error(result.error || "訂單建立失敗，請稍後再試。");
      const confirmedTotal = Number(result.order.total);
      if (!Number.isFinite(confirmedTotal) || confirmedTotal < 0) throw new Error("訂單已送出，但金額資料異常，請聯絡店家確認。");
      if (typeof result.order.tracking_token !== "string" || !/^[a-f0-9]{64}$/.test(result.order.tracking_token)) {
        throw new Error("訂單已送出，但查詢連結資料異常，請聯絡店家確認。");
      }
      setConfirmedOrder({ ...result.order, total: confirmedTotal });
      changeCart([]); setIdempotencyKey(""); setPickupAt(""); setUnconfirmed(null); setCartNotice("");
      answered = true;
      clearSentMark();
      rememberLastOrder(serializeCart(sentCart));
      writeStored(idempotencyStorageKey(params.slug), null, "sessionStorage");
    } catch (error) {
      // The other tab's answer counts: asking again could create the order twice.
      if (!answered && settledElsewhere()) return followStorage(true);
      if (!answered) setUnconfirmed({ key: requestKey, body, cart: sentCart });
      setCheckoutError(error instanceof Error ? error.message : "網路連線異常，請稍後再試。");
    } finally { setSubmitting(false); }
  }

  function changeQuantity(key: string, delta: number) {
    invalidateCheckoutAttempt();
    changeCart(cart.map(line => line.key === key ? { ...line, quantity: Math.min(MAX_QUANTITY, line.quantity + delta) } : line).filter(line => line.quantity > 0));
  }

  function editLine(lines: CartLine[]) {
    invalidateCheckoutAttempt();
    changeCart(lines);
  }

  if (settingsError && !tenant) return <main className="order-shell"><section className="store-option-note"><strong>店家資訊暫時無法讀取</strong><span>請稍後重新整理頁面。</span></section></main>;

  return <main className="order-shell">
    <header className="store-header"><Link className="store-brand" href="/">好在有食光</Link><span className="store-header-note">線上點餐 · PICK UP SOMETHING GOOD</span><button className="cart-mobile" onClick={() => setShowCart(!showCart)} aria-label="開啟購物車">購物車 <b>{count}</b></button></header>
    <section className="store-hero"><div className="store-hero-copy"><span className="eyebrow">{tenant?.area_label?.trim() || "線上點餐 · 到店取餐"}</span><h1>{tenant?.name || "好在有食光店家"}</h1><p>{tenant?.tagline?.trim() || "線上選好餐點，送出後到店取餐、現場付款。"}</p><div className="store-meta"><span>⌖ {tenant?.address || "店家地址尚未設定"}</span>{tenant?.phone && <a href={"tel:" + tenant.phone}>☎ {tenant.phone}</a>}</div><div className={"store-order-status " + (settingsLoading ? "loading" : isOpenNow ? "open" : "closed")} role="status">{settingsLoading ? "正在確認營業狀態…" : settingsError ? "營業資訊暫時無法讀取" : isOpenNow ? "線上接單中 · 預計備餐 " + (storeSettings?.prep_time_minutes ?? 20) + " 分鐘" : "目前暫停線上接單"}</div></div><div className="hero-stamp"><span>好在有食光</span><b>GOOD<br/>FOOD<br/>GOOD DAY</b></div></section>
    {announcement && <p className="store-announcement" role="status"><span>店家公告</span><b>{announcement}</b></p>}
    {scannedTable && fulfillment === "dine_in" && tableLabel === scannedTable && <p className="store-table-note"><strong>內用 · 桌號 {scannedTable}</strong><span>已幫您填好桌號，要換桌或改外帶，送出前都可以改。</span></p>}
    {interrupted&&!locked&&<section className="checkout-interrupted" role="alert"><strong>上一筆訂單可能已經送出</strong><span>剛才送出訂單時沒有收到結果，還不確定有沒有成立。{tenant?.phone?<>請先打電話 <a href={"tel:"+tenant.phone}>{tenant.phone}</a> 向店家確認，避免重複點餐。</>:"請先向店家確認，避免重複點餐。"}</span><div><button type="button" onClick={()=>settleInterrupted(true)}>訂單有成立，清空購物車</button><button type="button" onClick={()=>settleInterrupted(false)}>沒有成立，我要重新送出</button></div></section>}
    {cartNotice&&<p className="cart-notice" role="status"><span>{cartNotice}</span><button type="button" onClick={()=>setCartNotice("")}>知道了</button></p>}
    <div className="store-layout">
      <section className="menu-section"><div className="section-heading"><div><span className="eyebrow">OUR MENU</span><h2>今天想吃點什麼？</h2></div><span className="menu-count">{menuItems.length} 道好味道</span></div>
        {showReorder&&<section className="store-reorder" aria-label="再點一次"><div><strong>再點一次上次的餐點</strong><p>{lastOrder.map(line=>line.name+" ×"+line.quantity+(line.note?"（"+line.note+"）":"")).join("、")}</p>{reorder.lines.length===0&&<p>這些餐點今天都沒有供應。</p>}<button type="button" className="store-reorder-forget" onClick={forgetLastOrder}>清除紀錄</button></div><button type="button" className="store-reorder-add" disabled={!isOpenNow||settingsLoading||reorder.lines.length===0} onClick={orderAgain}>再點一次</button></section>}
        <nav className="category-tabs" aria-label="菜單分類">{categories.map(category=><button key={category.id} className={activeCategory===category.id?"active":""} onClick={()=>setActiveCategory(category.id)}>{category.name}</button>)}</nav>
        <div className="menu-grid">{visibleItems.map(item=><article className={"menu-card"+(item.sold_out_today?" is-sold-out":"")} key={item.id}><DishArt photoUrl={item.photo_url} category={activeCategoryName}/><div className="dish-info"><div className="dish-title-row"><h3>{item.name}</h3><strong>{money(item.price)}</strong></div>{item.description?<p>{item.description}</p>:<p className="dish-subtle">店家每日新鮮製作</p>}{item.modifierGroups.length>0&&!item.sold_out_today&&<small className="modifier-hint">{item.modifierGroups.length} 組規格可選</small>}{item.sold_out_today?<span className="sold-out-badge" role="status">今日售完</span>:<button className="add-button" onClick={()=>add(item)} disabled={!isOpenNow||settingsLoading||locked} aria-label={"加入"+item.name}>＋ {item.modifierGroups.length?"選規格":"加入"}</button>}</div></article>)}</div>
      </section>
      <aside ref={cartPanelRef} className={"cart-panel "+(showCart?"cart-open":"")}><div className="cart-heading"><div><span className="eyebrow">YOUR ORDER</span><h2>訂單明細</h2></div><span className="cart-count">{count} 件</span></div>
        {cart.length===0?<div className="empty-cart"><span>🥣</span><strong>購物車還是空的</strong><p>選幾道喜歡的餐點，開始今天的美味。</p></div>:<div className="cart-lines">{cart.map(line=><div className="cart-line" key={line.key}><div className="cart-line-main"><strong>{line.item.name}</strong><span>{money(line.unitPrice)} / 份</span>{selectionSummary(line.item,line.selections)&&<small>{selectionSummary(line.item,line.selections)}</small>}{unconfirmed?null:line.soldOut?<small className="cart-invalid">今日已售完，請移除</small>:line.invalid&&<small className="cart-invalid">規格已更新，請重新選擇</small>}{(itemNotes||line.note)&&<LineNote line={line} lineCount={cart.length} disabled={locked} onChange={value=>editLine(setLineNote(cart,line.key,value))} onSplit={()=>editLine(splitLine(cart,line.key))}/>}</div><div className="quantity-control"><button onClick={()=>changeQuantity(line.key,-1)} disabled={locked} aria-label={"減少"+line.item.name}>−</button><b>{line.quantity}</b><button onClick={()=>changeQuantity(line.key,1)} disabled={line.soldOut||locked||line.quantity>=MAX_QUANTITY} aria-label={"增加"+line.item.name}>＋</button></div></div>)}</div>}
        <fieldset className="cart-form" disabled={locked}><label className="field-label">取餐方式</label><div className="fulfillment-switch"><button className={fulfillment==="takeaway"?"selected":""} onClick={()=>{invalidateCheckoutAttempt();setFulfillment("takeaway");}}>外帶</button><button className={fulfillment==="dine_in"?"selected":""} onClick={()=>{invalidateCheckoutAttempt();setFulfillment("dine_in");}}>內用</button></div>
          {fulfillment==="dine_in"&&<label className="field-label">桌號<input value={tableLabel} onChange={e=>{invalidateCheckoutAttempt();setTableLabel(e.target.value);}} placeholder="請輸入桌號"/></label>}
          {fulfillment==="takeaway"&&(pickupOptions.length>0||pickupAt!=="")&&<label className="field-label">取餐時間<select value={pickupAt} aria-invalid={pickupUnavailable} onChange={e=>{invalidateCheckoutAttempt();setCheckoutError("");setPickupAt(e.target.value);}}><option value="">盡快（約 {storeSettings?.prep_time_minutes??20} 分鐘）</option>{pickupAt!==""&&!pickupOptions.some(option=>option.value===pickupAt)&&<option value={pickupAt}>{formatPickupTime(pickupAt)}{pickupUnavailable?"（已無法選擇）":""}</option>}{pickupOptions.map(option=><option key={option.value} value={option.value}>{option.label}</option>)}</select>{pickupUnavailable&&<small className="cart-invalid">這個時間已無法選擇，請重新選擇</small>}</label>}
          <label className="field-label">稱呼<input value={customerName} onChange={e=>{invalidateCheckoutAttempt();setCustomerName(e.target.value);}} placeholder="怎麼稱呼您？"/></label>
          <label className="field-label">聯絡電話<input value={customerPhone} onChange={e=>{invalidateCheckoutAttempt();setCustomerPhone(e.target.value);}} inputMode="tel" placeholder="方便店家聯絡"/></label>
          <label className="field-label">{itemNotes?"整張訂單的備註（選填）":"備註（選填）"}<textarea value={note} onChange={e=>{invalidateCheckoutAttempt();setNote(e.target.value);}} placeholder={itemNotes?"例如：餐具不用、請分開裝":"例如：不要香菜、餐具不用..."} rows={2}/></label>
        </fieldset>
        <div className="cart-total"><span>商品小計</span><strong>{money(subtotal)}</strong></div>
        {confirmedOrder?<div className="checkout-result" role="status"><strong>訂單已建立</strong><b>訂單編號 #{confirmedOrder.order_number}</b><span>應付金額 {money(confirmedOrder.total)}</span>{confirmedOrder.requested_pickup_at&&<p className="checkout-pickup">取餐時間 {formatPickupTime(confirmedOrder.requested_pickup_at)}</p>}<small>目前僅支援現場付款。請使用下方專屬連結查看訂單進度。</small><Link className="track-order-link" href={"/order/"+confirmedOrder.tracking_token}>查看訂單進度 →</Link><button onClick={()=>setConfirmedOrder(null)}>繼續點餐</button></div>:<>{!LEGAL_PAGES_DRAFT&&<p className="checkout-consent">送出訂單即表示您同意<Link href="/terms" target="_blank" rel="noopener">服務條款</Link>，並已閱讀<Link href="/privacy" target="_blank" rel="noopener">隱私權政策</Link>。</p>}<button className="checkout-button" onClick={submitOrder} disabled={submitting||(!unconfirmed&&(interrupted||settingsLoading||settingsError||!isOpenNow||cart.length===0||cart.some(line=>line.invalid)))}>{submitting?"正在送出…":unconfirmed?"確認這筆訂單":"送出訂單"} <span>→</span></button>{interrupted&&!locked&&<p className="checkout-retry">請先處理頁面上方「上一筆訂單可能已經送出」的提醒。</p>}{checkoutError&&<p className="checkout-error" role="alert">{checkoutError}</p>}{unconfirmed&&!submitting&&<p className="checkout-retry" role="status">這筆訂單可能已經送出。請按「確認這筆訂單」，不會重複下單；若一直無法確認，請直接聯絡店家。</p>}<p className="checkout-hint">{settingsLoading?"正在確認店家營業狀態…":settingsError?"暫時無法確認營業資訊，請稍後重試。":!isOpenNow?"店家目前未開放線上接單，您可以先瀏覽菜單。":"預計備餐時間約 "+(storeSettings?.prep_time_minutes??20)+" 分鐘。送出後會建立待確認訂單；目前僅支援現場付款。"}</p></>}
      </aside>
    </div>
    {selectedProduct&&<ModifierDialog key={selectedProduct.id} item={selectedProduct} disabled={!isOpenNow||locked} onClose={()=>setSelectedProduct(null)} onAdd={selections=>{addConfigured(selectedProduct,selections);setSelectedProduct(null);setShowCart(true);}}/>}
    <footer className="store-footer"><strong>好在有食光</strong><span>讓每一餐，都剛剛好。</span><small>線上點餐，到店現場付款。</small><nav className="legal-links" aria-label="法律資訊"><Link href="/terms">服務條款</Link><Link href="/privacy">隱私權政策</Link></nav></footer>
  </main>;
}
