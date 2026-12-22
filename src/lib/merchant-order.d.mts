export type StoreOrderSource = "phone" | "walk_in";
export type MerchantOrderInput = {
  tenantId: string; source: StoreOrderSource; customerName: string; customerPhone: string;
  fulfillment: "takeaway" | "dine_in"; tableLabel: string; note: string; pickupAt: string | null;
  isPaid: boolean; isCompleted: boolean;
  items: { product_id: string; quantity: number; selections: { group_id: string; option_ids: string[] }[]; note?: string }[];
};
export const STORE_ORDER_SOURCES: Readonly<Record<StoreOrderSource, string>>;
export function parseMerchantOrder(body: unknown, now?: Date): { value: MerchantOrderInput; error?: undefined } | { value?: undefined; error: string };
