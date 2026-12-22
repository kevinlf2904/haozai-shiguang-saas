"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { signOutMerchant } from "@/lib/merchant-sign-out";
import {
  buildQrCardSvg, isTemporaryOrigin, parseTableLabels, QR_CARD_HEIGHT, QR_CARD_WIDTH, qrCardFileName, storeOrderUrl,
} from "@/lib/store-qr.mjs";
import { StoreReviewNotice } from "../store-review-notice";
import "./qr.css";

type Membership = { tenant_id: string; role: string; tenants: { id: string; name: string; slug: string } | null };
type Mode = "counter" | "tables";
type Card = { tableLabel: string; url: string; image: string };

const CARDS_PER_PAGE = 4;
// Twice the drawing size: sharp enough for a convenience-store print.
const PICTURE_SCALE = 2;

// iPadOS introduces itself as a Mac, but no Mac has a touch screen.
const isAppleMobile = () => /iPhone|iPad|iPod/.test(navigator.userAgent)
  || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

// JPEG because convenience-store kiosks and every phone accept it.
async function savePicture(card: Card, fileName: string) {
  const picture = new Image();
  await new Promise((resolve, reject) => {
    picture.onload = resolve;
    picture.onerror = reject;
    picture.src = card.image;
  });
  const canvas = document.createElement("canvas");
  canvas.width = QR_CARD_WIDTH * PICTURE_SCALE;
  canvas.height = QR_CARD_HEIGHT * PICTURE_SCALE;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("canvas_unavailable");
  context.drawImage(picture, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.95));
  if (!blob) throw new Error("picture_failed");
  // iPhone and iPad get the share sheet (save the image, LINE, AirPrint): inside a home-screen
  // app a download link opens a view with no way back. Android downloads the file normally.
  const file = new File([blob], fileName, { type: "image/jpeg" });
  if (isAppleMobile() && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
    } catch (cause) {
      if (!(cause instanceof DOMException && cause.name === "AbortError")) throw cause;
    }
    return;
  }
  const address = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = address;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(address), 60_000);
}

export default function MerchantQrPage() {
  const router = useRouter();
  const [memberships, setMemberships] = useState<Membership[]>([]);
  const [tenantId, setTenantId] = useState("");
  const [origin, setOrigin] = useState("");
  const [homeScreenApp, setHomeScreenApp] = useState(false);
  const [mode, setMode] = useState<Mode>("counter");
  const [tableInput, setTableInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setOrigin(window.location.origin);
    setHomeScreenApp(window.matchMedia("(display-mode: standalone)").matches);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch("/api/merchant/settings", { cache: "no-store" });
        if (response.status === 401) { router.replace("/merchant/login"); return; }
        const result = await response.json() as { memberships?: Membership[]; error?: string };
        if (!response.ok) throw new Error(result.error || "無法讀取店家資料。");
        if (cancelled) return;
        const items = (result.memberships || []).filter(item => item.tenants);
        setMemberships(items);
        setTenantId(items[0]?.tenant_id || "");
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : "無法讀取店家資料。");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [router]);

  const store = memberships.find(item => item.tenant_id === tenantId)?.tenants;
  const tables = useMemo(() => parseTableLabels(tableInput), [tableInput]);
  const cards = useMemo<Card[]>(() => {
    if (!store || !origin) return [];
    return (mode === "counter" ? [""] : tables.labels).map(tableLabel => {
      const url = storeOrderUrl(origin, store.slug, tableLabel);
      const svg = buildQrCardSvg({ storeName: store.name, url, tableLabel });
      return { tableLabel, url, image: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg) };
    });
  }, [store, origin, mode, tables]);
  const pages = useMemo(() => {
    const result: Card[][] = [];
    for (let i = 0; i < cards.length; i += CARDS_PER_PAGE) result.push(cards.slice(i, i + CARDS_PER_PAGE));
    return result;
  }, [cards]);

  async function save(card: Card) {
    if (!store || saving) return;
    setSaving(true); setError("");
    try {
      await savePicture(card, qrCardFileName(store.name, card.tableLabel));
    } catch {
      setError("圖片沒有存成功，請再按一次；還是不行的話，請用手機瀏覽器或電腦開啟這一頁。");
    } finally { setSaving(false); }
  }

  async function signOut() {
    await signOutMerchant();
    router.replace("/merchant/login"); router.refresh();
  }

  return <main className="merchant-qr-shell">
    <div className="qr-controls">
      <header className="merchant-qr-header"><Link href="/" className="merchant-qr-brand">好在有食光 <span>店家管理</span></Link>
        <nav><Link href="/merchant/orders">訂單管理</Link><Link href="/merchant/stats">營業統計</Link><Link href="/merchant/products">商品管理</Link><Link href="/merchant/settings">營業設定</Link><Link href="/merchant/profile">店家資料</Link><Link href="/merchant/members">會員管理</Link><button onClick={signOut}>登出</button></nav></header>
      <StoreReviewNotice />
      <section className="merchant-qr-intro"><span>SCAN TO ORDER</span><h1>點餐 QR Code</h1><p>印出來貼在櫃台或桌上，客人用手機掃了就能點餐。</p>
        {memberships.length > 1 && <label>管理店家<select value={tenantId} onChange={event => setTenantId(event.target.value)}>{memberships.map(item => item.tenants && <option key={item.tenant_id} value={item.tenant_id}>{item.tenants.name}</option>)}</select></label>}
        {store && <small>目前店家：{store.name}</small>}
      </section>
      {error && <p className="qr-error" role="alert">{error}</p>}
      {loading ? <div className="qr-empty">正在載入…</div> : !store ? !error && <div className="qr-empty">目前帳號尚未加入任何店家。</div> : <>
        {origin && isTemporaryOrigin(origin) && <p className="qr-error" role="alert">你現在開的是測試網址（{origin}），印出來客人會掃不開。請到正式網站的後台再列印。</p>}
        <section className="qr-card-options">
          <div className="qr-modes" role="group" aria-label="要印哪一種">
            <button type="button" aria-pressed={mode === "counter"} onClick={() => setMode("counter")}><strong>櫃台海報</strong><span>一張 A4，內用外帶都能用</span></button>
            <button type="button" aria-pressed={mode === "tables"} onClick={() => setMode("tables")}><strong>每桌一張</strong><span>掃了自動填好桌號，一頁 A4 印四張</span></button>
          </div>
          {mode === "tables" && <label className="qr-tables">桌號
            <input value={tableInput} onChange={event => setTableInput(event.target.value)} placeholder="例如：1-8、吧台1" aria-describedby="qr-tables-hint" />
            <small id="qr-tables-hint">連號寫 1-8，其他用頓號或逗號隔開。{tables.labels.length > 0 && `共 ${tables.labels.length} 張。`}</small>
          </label>}
          {mode === "tables" && tables.error && <p className="qr-error" role="alert">{tables.error}</p>}
          <button type="button" className="qr-print" disabled={cards.length === 0} onClick={() => window.print()}>{mode === "tables" && cards.length > 0 ? `列印（${pages.length} 頁）` : "列印"}</button>
          {homeScreenApp && <p className="qr-help">你是從主畫面圖示開的，如果按列印沒有反應，請改用手機瀏覽器開啟這一頁。</p>}
          <p className="qr-help">沒有印表機的話，可以在列印畫面另存成 PDF，或按卡片下方的「存成圖片」，再拿去超商印。</p>
          <p className="qr-help">紙上如果多印了網址和日期，請在列印畫面把「頁首及頁尾」取消勾選。</p>
          <p className="qr-help">店裡有提供 Wi-Fi 的話請留意：同一個網路 10 分鐘內，還沒接的單最多 30 筆，接了就不算（取消的仍會算到滿 10 分鐘），所以忙的時候請記得隨手接單。萬一超過，客人改用手機行動網路就能送出。</p>
          <p className="qr-help">貼出去之前，請用一支沒登入過後台的手機掃掃看，確認客人打得開。</p>
          <p className="qr-address">客人會開啟：<a href={storeOrderUrl(origin, store.slug)} target="_blank" rel="noreferrer">{storeOrderUrl(origin, store.slug)}</a></p>
        </section>
      </>}
    </div>
    {pages.map(page => <section className={"qr-sheet " + (mode === "counter" ? "is-counter" : "is-tables")} key={page[0].url}>
      {page.map(card => <figure key={card.url}>
        {/* eslint-disable-next-line @next/next/no-img-element -- generated on this page, nothing to optimise */}
        <img src={card.image} width={QR_CARD_WIDTH} height={QR_CARD_HEIGHT} alt={`${store?.name} ${card.tableLabel ? "桌號 " + card.tableLabel : "櫃台"} 點餐 QR Code`} />
        <figcaption><button type="button" disabled={saving} onClick={() => void save(card)}>存成圖片{card.tableLabel && `（桌號 ${card.tableLabel}）`}</button></figcaption>
      </figure>)}
    </section>)}
  </main>;
}
