export type WeeklyHours = Record<string, { open: string; close: string }[]>;
export type ScheduleSettings = { is_accepting_orders?: boolean; weekly_hours?: WeeklyHours | null; closed_dates?: string[] | null };
export const STORE_TIME_ZONE: "Asia/Taipei";
export function taipeiParts(at?: Date): { date: string; day: string; time: string };
export function taipeiDateString(at?: Date): string;
export function isWithinBusinessHours(settings: ScheduleSettings | null | undefined, at?: Date): boolean;
export function isStoreOpenAt(settings: ScheduleSettings | null | undefined, at?: Date): boolean;
export function isSoldOutToday(soldOutOn: string | null | undefined, at?: Date): boolean;
export function isSoldOutColumnUnavailable(error: { code?: string | null; message?: string | null } | null | undefined): boolean;
