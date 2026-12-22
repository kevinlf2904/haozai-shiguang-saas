import type { PushSender } from "./push-notify.mjs";

/** none: nobody asked; failed: somebody did, but it could not be handed to the push service. */
export type ReadyNoticeResult = "sent" | "none" | "failed";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySupabase = any;

export const MAX_READY_DEVICES: number;
export function notifyOrderReady(input: {
  supabase: AnySupabase; orderId: string; env?: NodeJS.ProcessEnv; sender?: PushSender;
}): Promise<ReadyNoticeResult>;
export function forgetReadyDevices(input: { supabase: AnySupabase; orderId: string }): Promise<void>;
