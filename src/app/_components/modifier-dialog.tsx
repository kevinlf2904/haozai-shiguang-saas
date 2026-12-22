"use client";

import { useState } from "react";
import {
  calculateConfiguredPrice, selectionsAreValid, type CartSelection, type MenuItem, type ModifierGroup,
} from "@/lib/cart.mjs";
import "./modifier-dialog.css";

const money = (value: number) => "NT$" + Math.round(value).toLocaleString("zh-TW");
const deltaMoney = (value: number) => value > 0 ? "+" + money(value) : value < 0 ? "-" + money(Math.abs(value)) : "不加價";

type Props = {
  item: MenuItem;
  /** Nothing can be added right now, e.g. the store is closed. */
  disabled?: boolean;
  addLabel?: string;
  onAdd: (selections: CartSelection[]) => void;
  onClose: () => void;
};

/** Options of one dish, on the customer menu and the store's 加單 page. Use key={item.id}. */
export default function ModifierDialog({ item, disabled = false, addLabel = "加入購物車", onAdd, onClose }: Props) {
  const [chosenByGroup, setChosenByGroup] = useState<Record<string, string[]>>({});
  const selections = item.modifierGroups
    .map(group => ({ groupId: group.id, optionIds: chosenByGroup[group.id] || [] }))
    .filter(selection => selection.optionIds.length > 0);
  const price = calculateConfiguredPrice(item, selections);
  const valid = price !== null && selectionsAreValid(item, selections);

  function toggle(group: ModifierGroup, optionId: string) {
    setChosenByGroup(current => {
      const chosen = current[group.id] || [];
      if (group.selection_type === "single") return { ...current, [group.id]: chosen[0] === optionId ? [] : [optionId] };
      if (chosen.includes(optionId)) return { ...current, [group.id]: chosen.filter(id => id !== optionId) };
      if (chosen.length >= group.max_selections) return current;
      return { ...current, [group.id]: [...chosen, optionId] };
    });
  }

  return <div className="modifier-modal-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="modifier-modal" role="dialog" aria-modal="true" aria-labelledby="modifier-modal-title">
      <header><div><span className="eyebrow">CUSTOMIZE YOUR ORDER</span><h2 id="modifier-modal-title">{item.name}</h2><p>基本價格 {money(item.price)}</p></div><button type="button" aria-label="關閉規格選擇" onClick={onClose}>×</button></header>
      <div className="modifier-modal-groups">{item.modifierGroups.map(group => {
        const chosen = chosenByGroup[group.id] || [];
        return <fieldset key={group.id}>
          <legend>{group.name}<small>{group.is_required ? "必選" : "選填"} · {group.selection_type === "single" ? "單選" : "最多 " + group.max_selections + " 項"}</small></legend>
          {group.selection_type === "single" && !group.is_required && <label><input type="radio" name={"modifier-" + group.id} checked={chosen.length === 0} onChange={() => setChosenByGroup(current => ({ ...current, [group.id]: [] }))} /><span>不選擇</span><strong>不加價</strong></label>}
          {group.options.map(option => <label key={option.id}><input type={group.selection_type === "single" ? "radio" : "checkbox"} name={"modifier-" + group.id} checked={chosen.includes(option.id)} onChange={() => toggle(group, option.id)} /><span>{option.name}</span><strong>{deltaMoney(option.price_delta)}</strong></label>)}
        </fieldset>;
      })}</div>
      <footer><div><span>單份金額</span><strong>{price === null ? "—" : money(price)}</strong></div><button type="button" disabled={!valid || disabled || Boolean(item.sold_out_today)} onClick={() => onAdd(selections)}>{item.sold_out_today ? "今日售完" : addLabel}</button></footer>
    </section>
  </div>;
}
