"use client";

import { MAX_LINES, type CartLine } from "@/lib/cart.mjs";
import { MAX_ITEM_NOTE } from "@/lib/item-notes.mjs";
import "./line-note.css";

type Props = {
  line: CartLine;
  /** How many lines the order has; a full order cannot be split further. */
  lineCount: number;
  disabled: boolean;
  onChange: (note: string) => void;
  onSplit: () => void;
};

/** The note of one dish, on the customer menu and the store's 加單 page. */
export default function LineNote({ line, lineCount, disabled, onChange, onSplit }: Props) {
  return <div className="line-note">
    <input value={line.note} maxLength={MAX_ITEM_NOTE} disabled={disabled} aria-label={line.item.name + "的備註"}
      placeholder={line.quantity > 1 ? `備註（這 ${line.quantity} 份都一樣）` : "備註，例如：不要蔥"} onChange={event => onChange(event.target.value)} />
    {line.quantity > 1 && lineCount < MAX_LINES && <button type="button" disabled={disabled} onClick={onSplit}>其中 1 份要分開寫</button>}
  </div>;
}
