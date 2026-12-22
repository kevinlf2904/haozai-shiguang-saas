import type { StatsOrder } from "./daily-stats.mjs";

export type ExportKind = "daily" | "dishes" | "orders";
export type ExportOrder = StatsOrder & { order_number: number; created_at: string; fulfillment: string };
export const EXPORT_KINDS: Readonly<Record<ExportKind, string>>;
export function isValidStatsMonth(value: unknown): value is string;
export function monthDates(month: string, today: string): string[];
export function datesRange(dates: string[]): { startIso: string; endIso: string };
export function csvCell(value: unknown): string;
export function buildStatsCsv(kind: ExportKind, orders: ExportOrder[], dates: string[]): string;
export function exportFileName(storeName: string, kind: ExportKind, month: string, dates: string[]): string;
