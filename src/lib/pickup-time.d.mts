import type { ScheduleSettings } from "./store-hours.mjs";

export type PickupSettings = ScheduleSettings & { prep_time_minutes: number; pickup_interval_minutes?: number | null };
export type PickupOption = { value: string; label: string };
export const PICKUP_GRACE_MINUTES: number;
export const PICKUP_INTERVALS: readonly number[];
export function isPickupTimestamp(value: unknown): value is string;
export function formatPickupTime(value: string | null | undefined): string;
export function pickupTimeOptions(settings: PickupSettings | null | undefined, now?: Date): PickupOption[];
export function isPickupTimeAllowed(settings: PickupSettings | null | undefined, value: string, now?: Date): boolean;
export function sortOrdersByDueTime<T extends { status: string; order_number: number; created_at: string; due_at?: string | null }>(orders: T[]): T[];
type QueryError = { code?: string | null; message?: string | null };
export function isPickupColumnUnavailable(error: QueryError | null | undefined): boolean;
export function selectWithPickupColumns<R extends { error: QueryError | null }>(
  query: (columns: string) => PromiseLike<R>, pickupColumns: string, baseColumns: string,
): Promise<R>;
