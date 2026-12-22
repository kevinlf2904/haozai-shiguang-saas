-- 「今日售完」: the owner marks a dish sold out for the rest of today. The dish
-- stays on the public menu (shown as sold out) but cannot be ordered. The
-- marker is the Taipei business date, so it clears itself at the next Taipei
-- midnight without a scheduled job.
alter table public.products add column if not exists sold_out_on date;

comment on column public.products.sold_out_on is
  'Asia/Taipei date on which the dish is sold out; ordering is blocked only while this equals today.';

-- Checkout is enforced in the database, not only in the browser: any order line
-- for a dish that is sold out today is rejected. The trigger runs inside the
-- checkout transaction after create_public_order has locked the product row, so
-- a sold-out mark made at the same moment is never half-applied.
-- Trigger functions cannot be called as REST RPC, but it still lives in the
-- non-exposed private schema like the other helper functions.
create or replace function private.reject_sold_out_order_items()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.product_id is not null and exists (
    select 1 from public.products p
    where p.id = new.product_id
      and p.sold_out_on = (now() at time zone 'Asia/Taipei')::date
  ) then
    raise exception 'item_sold_out' using errcode = '22023';
  end if;
  return new;
end;
$$;

revoke all on function private.reject_sold_out_order_items() from public, anon, authenticated;

drop trigger if exists order_items_reject_sold_out on public.order_items;
create trigger order_items_reject_sold_out
  before insert on public.order_items
  for each row execute function private.reject_sold_out_order_items();
