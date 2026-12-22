// Server only (node:crypto keeps it out of the browser). Not marked with the
// server-only package because an E2E test calls the tracking route directly.
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { hashTrackingToken, loadTrackingKeyRing } from "./order-tracking-crypto.mjs";

const headers = { "Cache-Control": "no-store, max-age=0", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };

/** JSON answer of the tracking APIs: never cached, and the link is never passed on. */
export const trackingJson = (body: unknown, status = 200) => NextResponse.json(body, { status, headers });

export const orderNotFound = () => trackingJson({ error: "找不到訂單，或查詢連結已失效。" }, 404);

/** Finds the order a tracking link belongs to. Only its holder can reach what follows. */
export async function findTrackedOrder(token: string) {
  if (!/^[a-f0-9]{64}$/.test(token)) return { response: orderNotFound() };
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const trackingKeyRing = loadTrackingKeyRing();
  if (!url || !secret || !trackingKeyRing) return { response: trackingJson({ error: "訂單查詢服務暫時無法使用。" }, 503) };

  const supabase = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
  for (const [keyVersion, trackingSecret] of trackingKeyRing.keys) {
    const { data, error } = await supabase.from("public_order_tracking").select("order_id")
      .eq("key_version", keyVersion).eq("token_hash", hashTrackingToken(token, trackingSecret)).maybeSingle();
    if (error) break;
    if (data) return { supabase, orderId: String(data.order_id) };
  }
  return { response: orderNotFound() };
}
