import type { Metadata } from "next";
import OrderTrackingClient from "./tracking-client";

export const metadata: Metadata = {
  title: "訂單進度｜好在有食光",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
  // iPhones only allow notifications for pages added to the home screen. The manifest
  // has no start_url, so the icon opens the very order it was added from.
  manifest: "/order.webmanifest",
  appleWebApp: { capable: true, title: "好在有食光", statusBarStyle: "default" },
  icons: { apple: "/icons/apple-touch-icon.png" },
};

export default function OrderTrackingPage() {
  return <OrderTrackingClient />;
}
