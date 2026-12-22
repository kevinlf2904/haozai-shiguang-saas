-- 「店內加單」: staff key in an order taken by phone or at the counter, so the
-- order screen and the daily sales summary cover all of the store's business.
--
-- Adds one column on orders and the function create_merchant_order, and
-- re-declares enforce_order_status_transition so such an order can be voided.
-- create_public_order (online checkout) is not touched, and nothing is dropped.

-- Needs the pickup and due time columns of 20261222000200_order_pickup_time.sql.
do $$
begin
  if not exists (
    select 1 from pg_attribute
    where attrelid = 'public.orders'::regclass and attname = 'due_at' and not attisdropped
  ) then
    raise exception 'apply_20261222000200_order_pickup_time_first';
  end if;
end $$;

alter table public.orders
  add column if not exists source text not null default 'online'
    check (source in ('online', 'phone', 'walk_in'));

comment on column public.orders.source is
  'Where the order came from: online checkout, or keyed in by the store for a phone call / walk-in customer.';

-- Same transitions as 20261109000600_checkout_order_hardening.sql, plus one: an
-- order the store keyed in itself can be cancelled even when it is ready or
-- completed, because it may have been a typing mistake. Online orders cannot.
create or replace function public.enforce_order_status_transition()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.status = old.status then return new; end if;
  if not (
    (old.status = 'pending' and new.status in ('accepted','cancelled')) or
    (old.status = 'accepted' and new.status in ('preparing','cancelled')) or
    (old.status = 'preparing' and new.status in ('ready','cancelled')) or
    (old.status = 'ready' and new.status = 'completed') or
    (old.source <> 'online' and old.status in ('ready','completed') and new.status = 'cancelled')
  ) then
    raise exception 'invalid_order_status_transition' using errcode = '23514';
  end if;
  return new;
end;
$$;

-- Called by the server only (service_role), which passes the signed-in user as
-- p_actor; membership is checked again here. Compared with create_public_order:
-- - any member of the store may add an order; it is neither held back by the
--   network and phone limits of online checkout nor counted towards them;
-- - it works while online ordering is paused or outside business hours;
-- - name, phone and table are optional, and the order starts as accepted
--   (or completed when the food has already been handed over);
-- - the pickup time is any later moment today, not tied to the customer grid.
-- Prices, options and 今日售完 follow the same rules as create_public_order;
-- supabase/tests/016_merchant_manual_orders.sql checks both price a cart alike.
create or replace function public.create_merchant_order(
  p_actor uuid,
  p_tenant_id uuid,
  p_source text,
  p_customer_name text,
  p_customer_phone text,
  p_fulfillment public.fulfillment_type,
  p_table_label text,
  p_note text,
  p_pickup_at timestamptz,
  p_is_paid boolean,
  p_is_completed boolean,
  p_items jsonb,
  p_idempotency_key uuid,
  p_request_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uuid constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
  v_existing record;
  v_name text := coalesce(btrim(p_customer_name), '');
  v_phone text := regexp_replace(coalesce(p_customer_phone, ''), '[^0-9]', '', 'g');
  v_table text := nullif(btrim(coalesce(p_table_label, '')), '');
  v_prep integer;
  v_due_at timestamptz;
  v_item jsonb;
  v_selection jsonb;
  v_selections jsonb;
  v_option_id text;
  v_product record;
  v_group record;
  v_option record;
  v_quantity integer;
  v_count integer;
  v_distinct integer;
  v_unit_price bigint;
  v_subtotal bigint := 0;
  v_options jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_line jsonb;
  v_order public.orders%rowtype;
  v_order_item_id uuid;
begin
  if p_actor is null or not exists (
    select 1 from public.memberships m
    where m.tenant_id = p_tenant_id and m.user_id = p_actor
  ) then
    raise exception 'not_a_member' using errcode = '42501';
  end if;
  if not exists (select 1 from public.tenants t where t.id = p_tenant_id and t.is_active) then
    raise exception 'store_unavailable' using errcode = 'P0002';
  end if;

  if p_idempotency_key is null or coalesce(p_request_hash, '') !~ '^[a-f0-9]{64}$' then
    raise exception 'invalid_order_context' using errcode = '22023';
  end if;
  -- Same key space and lock as online checkout: sending the same order twice
  -- (lost answer, double tap) returns the first one.
  perform pg_advisory_xact_lock(hashtextextended(p_tenant_id::text || ':idem:' || p_idempotency_key::text, 0));
  select o.id, o.order_number, o.total, o.status, i.request_hash into v_existing
  from public.public_order_idempotency i
  join public.orders o on o.id = i.order_id
  where i.tenant_id = p_tenant_id and i.idempotency_key = p_idempotency_key;
  if found then
    if v_existing.request_hash <> p_request_hash then
      raise exception 'idempotency_key_payload_mismatch' using errcode = '22023';
    end if;
    return jsonb_build_object('id', v_existing.id, 'order_number', v_existing.order_number,
      'total', v_existing.total, 'status', v_existing.status);
  end if;

  if p_source is null or p_source not in ('phone', 'walk_in') then
    raise exception 'invalid_order_source' using errcode = '22023';
  end if;
  if p_fulfillment is null or p_is_paid is null or p_is_completed is null then
    raise exception 'invalid_order_context' using errcode = '22023';
  end if;
  if length(v_name) > 60 then
    raise exception 'invalid_customer_name' using errcode = '22023';
  end if;
  if v_phone <> '' and length(v_phone) not between 8 and 15 then
    raise exception 'invalid_customer_phone' using errcode = '22023';
  end if;
  if p_fulfillment = 'takeaway' then v_table := null; end if;
  if length(v_table) > 20 then
    raise exception 'invalid_table_label' using errcode = '22023';
  end if;
  if length(coalesce(p_note, '')) > 500 then
    raise exception 'note_too_long' using errcode = '22023';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'invalid_order_items' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) not between 1 and 30 then
    raise exception 'invalid_order_items' using errcode = '22023';
  end if;

  if p_fulfillment = 'dine_in' or p_is_completed then p_pickup_at := null; end if;
  -- Five minutes of grace, so "right now" is still accepted when typing takes a while.
  if p_pickup_at is not null and (
    p_pickup_at < now() - interval '5 minutes'
    or (p_pickup_at at time zone 'Asia/Taipei')::date is distinct from (now() at time zone 'Asia/Taipei')::date
  ) then
    raise exception 'pickup_time_unavailable' using errcode = '22023';
  end if;
  select s.prep_time_minutes into v_prep from public.store_settings s where s.tenant_id = p_tenant_id;
  v_due_at := case when p_is_completed then now()
    else coalesce(p_pickup_at, now() + make_interval(mins => coalesce(v_prep, 20))) end;

  for v_item in select value from jsonb_array_elements(p_items) loop
    if coalesce(v_item ->> 'quantity', '') !~ '^[1-9][0-9]?$' or coalesce(v_item ->> 'product_id', '') !~* v_uuid then
      raise exception 'item_unavailable_or_invalid' using errcode = '22023';
    end if;
    v_quantity := (v_item ->> 'quantity')::integer;
    select p.id, p.name, p.price, p.sold_out_on into v_product
    from public.products p
    join public.categories c on c.id = p.category_id and c.tenant_id = p.tenant_id
    where p.id = (v_item ->> 'product_id')::uuid and p.tenant_id = p_tenant_id
      and p.is_available and c.is_active
    for share of p, c;
    if not found then
      raise exception 'item_unavailable_or_invalid' using errcode = '22023';
    end if;
    if v_product.sold_out_on = (now() at time zone 'Asia/Taipei')::date then
      raise exception 'item_sold_out' using errcode = '22023';
    end if;

    v_unit_price := v_product.price;
    v_options := '[]'::jsonb;
    v_selections := coalesce(v_item -> 'selections', '[]'::jsonb);
    if jsonb_typeof(v_selections) <> 'array' then
      raise exception 'modifier_selection_invalid' using errcode = '22023';
    end if;
    select count(*), count(distinct lower(value ->> 'group_id')) into v_count, v_distinct
    from jsonb_array_elements(v_selections);
    if v_count > 20 or v_count <> v_distinct then
      raise exception 'modifier_selection_invalid' using errcode = '22023';
    end if;

    for v_selection in select value from jsonb_array_elements(v_selections) loop
      if coalesce(v_selection ->> 'group_id', '') !~* v_uuid
         or coalesce(jsonb_typeof(v_selection -> 'option_ids'), '') <> 'array' then
        raise exception 'modifier_selection_invalid' using errcode = '22023';
      end if;
      -- Only groups actively attached to this dish of this store.
      select g.id, g.name, g.selection_type, g.min_selections, g.max_selections into v_group
      from public.modifier_groups g
      join public.product_modifier_groups pmg on pmg.group_id = g.id and pmg.tenant_id = g.tenant_id
      where g.id = (v_selection ->> 'group_id')::uuid and g.tenant_id = p_tenant_id
        and g.is_active and pmg.is_active and pmg.product_id = v_product.id
      for share of g, pmg;
      if not found then
        raise exception 'modifier_selection_invalid' using errcode = '22023';
      end if;
      select count(*), count(distinct lower(value)) into v_count, v_distinct
      from jsonb_array_elements_text(v_selection -> 'option_ids');
      if v_count <> v_distinct or v_count not between v_group.min_selections and v_group.max_selections
         or (v_group.selection_type = 'single' and v_count > 1) then
        raise exception 'modifier_selection_invalid' using errcode = '22023';
      end if;
      for v_option_id in select value from jsonb_array_elements_text(v_selection -> 'option_ids') loop
        if coalesce(v_option_id, '') !~* v_uuid then
          raise exception 'modifier_selection_invalid' using errcode = '22023';
        end if;
        select o.name, o.price_delta into v_option
        from public.modifier_options o
        where o.id = v_option_id::uuid and o.group_id = v_group.id
          and o.tenant_id = p_tenant_id and o.is_available
        for share;
        if not found then
          raise exception 'modifier_selection_invalid' using errcode = '22023';
        end if;
        v_unit_price := v_unit_price + v_option.price_delta;
        v_options := v_options || jsonb_build_array(jsonb_build_object(
          'group_name', v_group.name, 'option_name', v_option.name, 'price_delta', v_option.price_delta));
      end loop;
    end loop;

    -- A required group cannot be left out.
    if exists (
      select 1
      from public.modifier_groups g
      join public.product_modifier_groups pmg on pmg.group_id = g.id and pmg.tenant_id = g.tenant_id
      where g.tenant_id = p_tenant_id and pmg.product_id = v_product.id
        and g.is_active and pmg.is_active and g.is_required
        and not exists (
          select 1 from jsonb_array_elements(v_selections) as s(value)
          where lower(s.value ->> 'group_id') = g.id::text)
    ) then
      raise exception 'modifier_selection_invalid' using errcode = '22023';
    end if;

    v_subtotal := v_subtotal + v_unit_price * v_quantity;
    if v_unit_price not between 0 and 2000000000 or v_subtotal > 2000000000 then
      raise exception 'order_total_exceeds_limit' using errcode = '22023';
    end if;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'product_id', v_product.id, 'product_name', v_product.name, 'unit_price', v_unit_price,
      'quantity', v_quantity, 'options', v_options));
  end loop;

  insert into public.orders(
    tenant_id, source, customer_name, customer_phone, fulfillment, table_label, note,
    status, payment_status, subtotal, total, requested_pickup_at, due_at
  ) values (
    p_tenant_id, p_source,
    case when v_name <> '' then v_name when p_source = 'phone' then '電話訂餐' else '現場點餐' end,
    v_phone, p_fulfillment, v_table, btrim(coalesce(p_note, '')),
    case when p_is_completed then 'completed' else 'accepted' end::public.order_status,
    case when p_is_paid then 'paid' else 'unpaid' end::public.payment_status,
    v_subtotal::integer, v_subtotal::integer, p_pickup_at, v_due_at
  )
  returning * into v_order;

  insert into public.public_order_idempotency(tenant_id, idempotency_key, request_hash, order_id)
  values (p_tenant_id, p_idempotency_key, p_request_hash, v_order.id);

  for v_line in select value from jsonb_array_elements(v_lines) loop
    insert into public.order_items(
      order_id, tenant_id, product_id, product_name, unit_price, quantity, line_total
    ) values (
      v_order.id, p_tenant_id, (v_line ->> 'product_id')::uuid, v_line ->> 'product_name',
      (v_line ->> 'unit_price')::integer, (v_line ->> 'quantity')::integer,
      (v_line ->> 'unit_price')::integer * (v_line ->> 'quantity')::integer
    )
    returning id into v_order_item_id;
    insert into public.order_item_options(order_item_id, tenant_id, group_name, option_name, price_delta, sort_order)
    select v_order_item_id, p_tenant_id, o.value ->> 'group_name', o.value ->> 'option_name',
      (o.value ->> 'price_delta')::integer, o.ordinality::integer
    from jsonb_array_elements(v_line -> 'options') with ordinality as o(value, ordinality);
  end loop;

  return jsonb_build_object('id', v_order.id, 'order_number', v_order.order_number,
    'total', v_order.total, 'status', v_order.status);
end;
$$;

revoke all on function public.create_merchant_order(uuid,uuid,text,text,text,public.fulfillment_type,text,text,timestamptz,boolean,boolean,jsonb,uuid,text)
  from public, anon, authenticated;
grant execute on function public.create_merchant_order(uuid,uuid,text,text,text,public.fulfillment_type,text,text,timestamptz,boolean,boolean,jsonb,uuid,text)
  to service_role;
