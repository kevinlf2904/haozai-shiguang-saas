export type StatsOrder = {
  status: string;
  payment_status: string;
  total: number;
  source?: string;
  order_items?: { product_id: string | null; product_name: string; quantity: number; line_total: number }[] | null;
};
export type DishSales = { key: string; name: string; quantity: number; amount: number };
export type DailySummary = {
  orderCount: number; revenue: number; paidAmount: number; unpaidAmount: number; unpaidCount: number;
  pendingCount: number; pendingAmount: number; pendingPaidCount: number; pendingPaidAmount: number;
  cancelledCount: number; cancelledPaidCount: number; cancelledPaidAmount: number;
  storeOrderCount: number; storeOrderAmount: number;
  dishes: DishSales[];
};
export const COUNTED_ORDER_STATUSES: readonly string[];
export function isValidStatsDate(value: unknown): value is string;
export function taipeiDayRange(date: string): { startIso: string; endIso: string } | null;
export function shiftStatsDate(date: string, days: number): string;
export function summarizeDailyOrders(orders?: StatsOrder[]): DailySummary;
