"use client";

import { useState } from "react";
import { EXPORT_KINDS, type ExportKind } from "@/lib/stats-export.mjs";

const MONTHS_BACK = 24;

/** "2026-12" and the months before it. */
function recentMonths(today: string) {
  const [year, month] = today.split("-").map(Number);
  return Array.from({ length: MONTHS_BACK }, (_, back) => new Date(Date.UTC(year, month - 1 - back, 1)).toISOString().slice(0, 7));
}

/** Downloads one month of the sales summary as a file for Excel. */
export default function StatsDownload({ tenantId, today }: { tenantId: string; today: string }) {
  const months = recentMonths(today);
  const [chosenMonth, setChosenMonth] = useState("");
  const [kind, setKind] = useState<ExportKind>("daily");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null);
  const month = months.includes(chosenMonth) ? chosenMonth : months[0];

  async function download() {
    setBusy(true); setMessage(null);
    try {
      const response = await fetch("/api/merchant/stats/export?" + new URLSearchParams({ tenantId, month, kind }), { cache: "no-store" })
        .catch(() => { throw new Error("連不上網路，請確認連線後再試一次。"); });
      if (!response.ok) {
        const result = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(result.error || "下載失敗，請稍後再試。");
      }
      const name = response.headers.get("Content-Disposition")?.match(/filename\*=UTF-8''([^;]+)/)?.[1];
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = name ? decodeURIComponent(name) : `${kind}-${month}.csv`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setMessage({ text: "已下載「" + link.download + "」。", failed: false });
    } catch (cause) {
      setMessage({ text: cause instanceof Error ? cause.message : "下載失敗，請稍後再試。", failed: true });
    } finally { setBusy(false); }
  }

  return <section className="stats-download" aria-label="下載統計">
    <h2>下載統計</h2>
    <div>
      <label>月份<select value={month} onChange={event => setChosenMonth(event.target.value)}>{months.map(value => <option key={value} value={value}>{value.replace("-", " 年 ") + " 月"}</option>)}</select></label>
      <label>內容<select value={kind} onChange={event => setKind(event.target.value as ExportKind)}>{Object.entries(EXPORT_KINDS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      <button type="button" disabled={busy} onClick={() => void download()}>{busy ? "準備中…" : "下載"}</button>
    </div>
    <p>可以用 Excel 或 Google 試算表開啟（CSV 檔），數字和本頁相同，不含顧客的稱呼、電話與備註。</p>
    {message && <p className={message.failed ? "stats-error" : "stats-download-done"} role={message.failed ? "alert" : "status"}>{message.text}</p>}
  </section>;
}
