"use client";

import { useState } from "react";
import { currentAnnouncement, MAX_ANNOUNCEMENT } from "@/lib/announcement.mjs";

export type AnnouncementSettings = { announcement?: string; announcement_until?: string | null };

/** 「店家公告」: saved on its own, so it can be changed in the middle of service. */
export default function AnnouncementCard({ tenantId, saved, onSaved }: {
  tenantId: string; saved: AnnouncementSettings; onSaved: (settings: AnnouncementSettings) => void;
}) {
  const [text, setText] = useState(saved.announcement || "");
  const [todayOnly, setTodayOnly] = useState(!saved.announcement || Boolean(saved.announcement_until));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const shown = currentAnnouncement(saved);
  const unsaved = text.trim() !== (saved.announcement || "")
    || Boolean(saved.announcement) && todayOnly !== Boolean(saved.announcement_until);

  async function save(announcement: string) {
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/merchant/settings", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId, announcement, announcementTodayOnly: todayOnly }),
      });
      const result = await response.json().catch(() => ({})) as { settings?: AnnouncementSettings; error?: string };
      if (!response.ok || !result.settings) throw new Error(result.error || "儲存公告失敗，請稍後再試。");
      onSaved(result.settings);
      setText(result.settings.announcement || "");
      if (!result.settings.announcement) setTodayOnly(true);
      setNotice(result.settings.announcement ? "公告已更新。" : "公告已移除。");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "儲存公告失敗，請稍後再試。"); }
    finally { setBusy(false); }
  }

  return <section className="settings-card announcement-card" aria-label="店家公告">
    <h2>店家公告</h2>
    <p>顯示在點餐頁菜單上方的一句話，例如「今天滷味提早賣完」。</p>
    <p className="announcement-current">{shown ? <>客人現在看到：<strong>{shown}</strong>{saved.announcement_until ? "（今天結束後自動消失）" : ""}</>
      : saved.announcement ? "上次的公告已經過期，客人看不到了。要再用一次，請按「更新公告」。" : "目前沒有公告。"}</p>
    <input aria-label="公告內容" maxLength={MAX_ANNOUNCEMENT} value={text} disabled={busy} placeholder="想告訴客人的一句話"
      onChange={event => { setText(event.target.value); setNotice(""); }} />
    <div className="announcement-actions">
      <select aria-label="公告顯示多久" value={todayOnly ? "today" : "always"} disabled={busy} onChange={event => setTodayOnly(event.target.value === "today")}>
        <option value="today">只顯示今天</option><option value="always">一直顯示，直到我移除</option>
      </select>
      <button type="button" disabled={busy || !text.trim()} onClick={() => void save(text)}>{busy ? "儲存中…" : "更新公告"}</button>
      {saved.announcement && <button type="button" className="is-quiet" disabled={busy} onClick={() => void save("")}>移除公告</button>}
    </div>
    {unsaved && <p className="announcement-unsaved">{text.trim() ? "還沒更新：公告要按「更新公告」才會換，不會跟著下面的營業設定一起儲存。"
      : "還沒移除：要拿掉公告請按「移除公告」。"}</p>}
    {error && <p className="settings-error" role="alert">{error}</p>}
    {notice && <p className="settings-notice" role="status">{notice}</p>}
  </section>;
}
