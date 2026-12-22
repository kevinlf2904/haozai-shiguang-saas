"use client";

import { useState } from "react";

/**
 * Lets the customer cancel until the store accepts the order; after that, whom to call.
 * Asks on the page itself, because some in-app browsers never show confirm().
 */
export default function CancelOrder({ token, canCancel, phone, onCancelled, onChanged }: {
  token: string; canCancel: boolean; phone: string | null; onCancelled: () => void; onChanged: () => Promise<void>;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function cancel() {
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/orders/${token}/cancel`, { method: "POST" })
        .catch(() => { throw new Error("網路連線異常，還不確定有沒有取消，請再試一次。"); });
      const result = await response.json().catch(() => ({})) as { error?: string };
      setAsking(false);
      if (response.ok) onCancelled();
      else setError(result.error || "目前無法取消，請稍後再試。");
      // Also after a refusal: the store has usually just accepted the order.
      await onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "目前無法取消，請稍後再試。");
    } finally { setBusy(false); }
  }

  return <section className="tracking-notice is-plain" aria-label="取消訂單">
    <div>
      <strong>{!canCancel ? "需要更改或取消？" : asking ? "確定要取消這筆訂單嗎？" : "不想要了？"}</strong>
      <span>{!canCancel ? <>請直接聯絡店家{phone && <>：<a href={"tel:" + phone}>{phone}</a></>}</>
        : asking ? "取消後無法復原，想吃的話要重新點餐。" : "店家接單前可以自己取消。"}</span>
      {error && <span className="tracking-notice-error" role="alert">{error}</span>}
    </div>
    {canCancel && <div className="tracking-notice-actions">
      {asking ? <>
        <button type="button" className="is-quiet" disabled={busy} onClick={() => setAsking(false)}>先不要</button>
        <button type="button" className="is-danger" disabled={busy} onClick={() => void cancel()}>{busy ? "取消中…" : "確定取消"}</button>
      </> : <button type="button" className="is-quiet" onClick={() => { setError(""); setAsking(true); }}>取消訂單</button>}
    </div>}
  </section>;
}
