export type ModifierOption = { id: string; name: string; price_delta: number; sort_order: number };
export type ModifierGroup = {
  id: string; name: string; selection_type: "single" | "multiple"; is_required: boolean;
  min_selections: number; max_selections: number; sort_order: number; options: ModifierOption[];
};
export type MenuItem = {
  id: string; category_id: string; name: string; description: string; price: number;
  is_available: boolean; sort_order: number; sold_out_today?: boolean; photo_url?: string | null;
  modifierGroups: ModifierGroup[];
};
export type CartSelection = { groupId: string; optionIds: string[] };
export type CartLine = {
  key: string; item: MenuItem; quantity: number; note: string; selections: CartSelection[]; unitPrice: number;
  invalid?: boolean; soldOut?: boolean;
};
export type SavedLine = { productId: string; name: string; unitPrice?: number; quantity: number; note?: string; selections: CartSelection[] };
export type RebuiltCart = { lines: CartLine[]; removed: string[]; soldOut: string[]; changed: string[]; repriced: boolean };

export const MAX_QUANTITY: number;
export const MAX_LINES: number;
export const CART_MAX_AGE_MS: number;
export const LAST_ORDER_MAX_AGE_MS: number;
export function calculateConfiguredPrice(item: MenuItem, selections: CartSelection[]): number | null;
export function selectionsAreValid(item: MenuItem, selections: CartSelection[]): boolean;
export function selectionSummary(item: MenuItem, selections: CartSelection[]): string;
export function normalizeSelections(selections: CartSelection[]): CartSelection[];
export function cartLineKey(productId: string, normalizedSelections: CartSelection[]): string;
export function buildCartLine(item: MenuItem, selections: CartSelection[], quantity?: number, note?: string): CartLine;
export function addToCart(cart: CartLine[], item: MenuItem, selections: CartSelection[]): CartLine[];
export function setLineNote(cart: CartLine[], key: string, note: string): CartLine[];
export function splitLine(cart: CartLine[], key: string): CartLine[];
export function refreshCart(cart: CartLine[], menu: MenuItem[]): CartLine[];
export function orderItems(cart: CartLine[]): { productId: string; quantity: number; selections: CartSelection[]; note?: string }[];
export function serializeCart(cart: CartLine[], now?: number): string;
export function parseSavedCart(text: string | null, maxAgeMs: number, now?: number): SavedLine[];
export function pruneSavedCart(text: string | null, menu: MenuItem[]): string | null;
export function rebuildCart(savedLines: SavedLine[], menu: MenuItem[], options?: { onlyOrderable?: boolean }): RebuiltCart;
export function rebuildNotice(result: RebuiltCart, options?: { onlyOrderable?: boolean }): string;
