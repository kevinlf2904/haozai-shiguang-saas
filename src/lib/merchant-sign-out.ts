"use client";

import { rememberStorePush } from "@/lib/browser-push";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";

/**
 * Signs the merchant out, first turning off this device's push notifications
 * so a shared tablet or a handed-over phone stops receiving the store's orders.
 * Push cleanup is best-effort and never blocks signing out.
 */
export async function signOutMerchant() {
  rememberStorePush(false);
  try {
    if ("serviceWorker" in navigator) {
      const registration = await navigator.serviceWorker.getRegistration("/");
      const subscription = await registration?.pushManager?.getSubscription();
      if (subscription) {
        const response = await fetch("/api/merchant/push", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ endpoint: subscription.endpoint }),
        }).catch(() => undefined);
        // Last resort only: it also ends a ready notification this device is waiting for.
        if (!response?.ok) await subscription.unsubscribe().catch(() => false);
      }
    }
  } catch {
    // Unsupported browsers or blocked service workers: just sign out.
  }
  await createSupabaseBrowserClient().auth.signOut();
}
