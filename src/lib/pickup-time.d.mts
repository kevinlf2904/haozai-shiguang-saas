import type { ScheduleSettings } from "./store-hours.mjs";

export type PickupSettings = ScheduleSettings & { prep_time_minutes: number; pickup_interval_minutes?: number | null };
export type PickupOption = { value: string; label: string };
export const PICKUP_GRACE_MINUTES: number;
export function formatPickupTime(value: string | null | undefined): string;
export function pickupTimeOptions(settings: PickupSettings | null | undefined, now?: Date): PickupOption[];
export function isPickupTimeAllowed(settings: PickupSettings | null | undefined, value: string, now?: Date): boolean;
export function sortOrdersByDueTime<T extends { status: string; order_number: number; created_at: string; due_at?: string | null }>(orders: T[]): T[];
export function isPickupColumnUnavailable(error: { code?: string | null; message?: string | null } | null | undefined): boolean;
