-- 「單品備註」: every dish of an order can carry its own note (「這碗不要蔥」).
-- The note for the whole order (orders.note) stays as it is.
--
-- Adds one column and re-declares create_public_order and create_merchant_order
-- with the same arguments, so their grants stay. Nothing is dropped, and callers
-- that send no note keep working.

-- Both functions below build on these two migrations.
do $$
begin
  if not exists (
    select 1 from pg_attribute
    where attrelid = 'public.public_order_ip_limits'::regclass and attname = 'order_id' and not attisdropped
  ) then
    raise exception 'apply_20261222000300_dine_in_order_limits_first';
  end if;
  if to_regprocedure('public.create_merchant_order(uuid,uuid,text,text,text,public.fulfillment_type,text,text,timestamptz,boolean,boolean,jsonb,uuid,text)') is null then
    raise exception 'apply_20261222000400_merchant_manual_orders_first';
  end if;
end $$;

-- Same length as MAX_ITEM_NOTE in src/lib/item-notes.mjs.
alter table public.order_items
  add column if not exists note text not null default ''
    constraint order_items_note_length check (length(note) <= 100);

comment on column public.order_items.note is
  'What the customer or the store wrote about this dish; empty when nothing was written.';

-- Same as 20261222000300_dine_in_order_limits.sql, plus the note of each item.
create or replace function public.create_public_order(
  p_tenant_slug text,
  p_customer_name text,
  p_customer_phone text,
  p_fulfillment public.fulfillment_type,
  p_table_label text,
  p_note text,
  p_items jsonb,
  p_idempotency_key uuid,
  p_client_ip_hash text,
  p_phone_hash text,
  p_request_hash text,
  p_requested_pickup_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tenant_id uuid;
  v_order_id uuid;
  v_order_number bigint;
  v_subtotal bigint := 0;
  v_phone text;
  v_item jsonb;
  v_selection jsonb;
  v_option_id text;
  v_existing_order jsonb;
  v_existing_request_hash text;
  v_settings public.store_settings%rowtype;
  v_local_now timestamp;
  v_day_key text;
  v_slots jsonb;
  v_product_id uuid;
  v_product_name text;
  v_base_price integer;
  v_unit_price bigint;
  v_modifier_total bigint;
  v_quantity integer;
  v_selections jsonb;
  v_snapshots jsonb;
  v_group_id uuid;
  v_group_name text;
  v_selection_type text;
  v_is_required boolean;
  v_min_selections integer;
  v_max_selections integer;
  v_selected_count integer;
  v_distinct_count integer;
  v_option_name text;
  v_option_delta integer;
  v_order_item_id uuid;
  v_line_total bigint;
  v_priced_items jsonb := '[]'::jsonb;
  v_priced_item jsonb;
  v_group_record record;
  v_due_at timestamptz;
  v_network_orders integer;
  v_network_unhandled integer;
begin
  if p_tenant_slug is null or length(p_tenant_slug) not between 3 and 50 then
    raise exception 'invalid_store' using errcode = '22023';
  end if;
  if p_customer_name is null or length(btrim(p_customer_name)) not between 1 and 60 then
    raise exception 'invalid_customer_name' using errcode = '22023';
  end if;
  v_phone := regexp_replace(coalesce(p_customer_phone,''), '[^0-9]', '', 'g');
  if length(v_phone) not between 8 and 15 then
    raise exception 'invalid_customer_phone' using errcode = '22023';
  end if;
  if p_fulfillment = 'dine_in' and (p_table_label is null or length(btrim(p_table_label)) not between 1 and 20) then
    raise exception 'table_required' using errcode = '22023';
  end if;
  if p_fulfillment = 'takeaway' then p_table_label := null; end if;
  -- Dine-in food is served as soon as it is ready; only takeaway has a pickup time.
  if p_fulfillment = 'dine_in' then p_requested_pickup_at := null; end if;
  if p_note is not null and length(p_note) > 500 then
    raise exception 'note_too_long' using errcode = '22023';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'invalid_order_items' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) < 1 or jsonb_array_length(p_items) > 30 then
    raise exception 'invalid_order_items' using errcode = '22023';
  end if;

  select t.id into v_tenant_id
  from public.tenants t where t.slug = p_tenant_slug and t.is_active = true;
  if v_tenant_id is null then
    raise exception 'store_unavailable' using errcode = 'P0002';
  end if;

  if p_idempotency_key is null or p_client_ip_hash is null
     or p_client_ip_hash !~ '^[a-f0-9]{64}$'
     or p_phone_hash is null or p_phone_hash !~ '^[a-f0-9]{64}$'
     or p_request_hash is null or length(p_request_hash) <> 64
     or p_request_hash !~ '^[a-f0-9]+$' then
    raise exception 'invalid_checkout_context' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_tenant_id::text || ':idem:' || p_idempotency_key::text, 0));
  select jsonb_build_object('id', o.id, 'order_number', o.order_number,
    'subtotal', o.subtotal, 'total', o.total, 'currency', 'TWD', 'status', o.status,
    'requested_pickup_at', o.requested_pickup_at), i.request_hash
    into v_existing_order, v_existing_request_hash
  from public.public_order_idempotency i
  join public.orders o on o.id = i.order_id
  where i.tenant_id = v_tenant_id and i.idempotency_key = p_idempotency_key;
  if v_existing_order is not null then
    if v_existing_request_hash <> p_request_hash then
      raise exception 'idempotency_key_payload_mismatch' using errcode = '22023';
    end if;
    return v_existing_order;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_tenant_id::text || ':ip:' || p_client_ip_hash, 0));
  -- Customers on the store's Wi-Fi share one network. An order the store has
  -- accepted no longer counts towards the smaller limit, so a busy room keeps
  -- ordering while the store keeps accepting.
  select count(*),
         count(*) filter (where o.id is null or o.status in ('pending', 'cancelled'))
    into v_network_orders, v_network_unhandled
  from public.public_order_ip_limits r
  left join public.orders o on o.id = r.order_id
  where r.tenant_id = v_tenant_id and r.ip_hash = p_client_ip_hash
    and r.created_at > now() - interval '10 minutes';
  if v_network_unhandled >= 30 or v_network_orders >= 120 then
    raise exception 'order_ip_rate_limited' using errcode = 'P0001';
  end if;

  select * into v_settings
  from public.store_settings
  where tenant_id = v_tenant_id
  for share;

  if found then
    if not v_settings.is_accepting_orders then
      raise exception 'store_unavailable' using errcode = 'P0002';
    end if;
    v_local_now := now() at time zone 'Asia/Taipei';
    if v_local_now::date = any(v_settings.closed_dates) then
      raise exception 'store_closed' using errcode = 'P0002';
    end if;
    if v_settings.weekly_hours <> '{}'::jsonb then
      v_day_key := case extract(isodow from v_local_now)::integer
        when 1 then 'mon' when 2 then 'tue' when 3 then 'wed'
        when 4 then 'thu' when 5 then 'fri' when 6 then 'sat'
        else 'sun' end;
      v_slots := coalesce(v_settings.weekly_hours -> v_day_key, '[]'::jsonb);
      if not public.is_within_business_slots(v_slots, v_local_now::time) then
        raise exception 'store_closed' using errcode = 'P0002';
      end if;
    end if;
  end if;

  if p_requested_pickup_at is not null
     and not private.is_pickup_time_allowed(v_settings, now(), p_requested_pickup_at) then
    raise exception 'pickup_time_unavailable' using errcode = '22023';
  end if;
  v_due_at := coalesce(
    p_requested_pickup_at,
    now() + make_interval(mins => coalesce(v_settings.prep_time_minutes, 20))
  );

  -- Build a trusted price/snapshot representation while locking all catalog rows.
  for v_item in select value from jsonb_array_elements(p_items) loop
    if coalesce(v_item ->> 'quantity','') !~ '^[0-9]+$'
       or (v_item ->> 'quantity')::integer not between 1 and 99 then
      raise exception 'item_unavailable_or_invalid' using errcode = '22023';
    end if;
    v_quantity := (v_item ->> 'quantity')::integer;
    if length(coalesce(v_item ->> 'note', '')) > 100 then
      raise exception 'item_note_too_long' using errcode = '22023';
    end if;

    if nullif(v_item ->> 'product_id','') is not null then
      if (v_item ->> 'product_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
        raise exception 'item_unavailable_or_invalid' using errcode = '22023';
      end if;
      v_product_id := (v_item ->> 'product_id')::uuid;
      select p.name, p.price into v_product_name, v_base_price
      from public.products p
      join public.categories c on c.id = p.category_id and c.tenant_id = p.tenant_id
      where p.id = v_product_id and p.tenant_id = v_tenant_id
        and p.is_available and c.is_active
      for share of p, c;
    else
      -- Backward compatibility for the previous name/category checkout payload.
      select p.id, p.name, p.price into v_product_id, v_product_name, v_base_price
      from public.products p
      join public.categories c on c.id = p.category_id and c.tenant_id = p.tenant_id
      where p.tenant_id = v_tenant_id
        and p.name = v_item ->> 'product_name'
        and c.name = v_item ->> 'category_name'
        and p.is_available and c.is_active
      for share of p, c;
    end if;
    if not found then
      raise exception 'item_unavailable_or_invalid' using errcode = '22023';
    end if;
    -- 今日售完: reject before the order row is inserted so a refused checkout
    -- does not consume an order number. The product row is already locked.
    if exists (
      select 1 from public.products p
      where p.id = v_product_id
        and p.sold_out_on = (now() at time zone 'Asia/Taipei')::date
    ) then
      raise exception 'item_sold_out' using errcode = '22023';
    end if;

    v_modifier_total := 0;
    v_snapshots := '[]'::jsonb;
    v_selections := coalesce(v_item -> 'selections', '[]'::jsonb);
    if jsonb_typeof(v_selections) <> 'array' then
      raise exception 'modifier_selection_invalid' using errcode = '22023';
    end if;
    if jsonb_array_length(v_selections) > 20 then
      raise exception 'modifier_selection_invalid' using errcode = '22023';
    end if;

    select count(*), count(distinct lower(value ->> 'group_id'))
      into v_selected_count, v_distinct_count
    from jsonb_array_elements(v_selections);
    if v_selected_count <> v_distinct_count then
      raise exception 'modifier_selection_invalid' using errcode = '22023';
    end if;

    -- Each submitted group must be actively attached to this product and tenant.
    for v_selection in select value from jsonb_array_elements(v_selections) loop
      if coalesce(v_selection ->> 'group_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
        raise exception 'modifier_selection_invalid' using errcode = '22023';
      end if;
      if coalesce(jsonb_typeof(v_selection -> 'option_ids'), '') <> 'array' then
        raise exception 'modifier_selection_invalid' using errcode = '22023';
      end if;
      if jsonb_array_length(v_selection -> 'option_ids') > 20 then
        raise exception 'modifier_selection_invalid' using errcode = '22023';
      end if;
      v_group_id := (v_selection ->> 'group_id')::uuid;

      select g.name, g.selection_type, g.is_required, g.min_selections, g.max_selections
        into v_group_name, v_selection_type, v_is_required, v_min_selections, v_max_selections
      from public.modifier_groups g
      join public.product_modifier_groups pmg
        on pmg.group_id = g.id and pmg.tenant_id = g.tenant_id
      where g.id = v_group_id and g.tenant_id = v_tenant_id
        and g.is_active and pmg.is_active and pmg.product_id = v_product_id
      for share of g, pmg;
      if not found then
        raise exception 'modifier_selection_invalid' using errcode = '22023';
      end if;

      select count(*), count(distinct lower(value))
        into v_selected_count, v_distinct_count
      from jsonb_array_elements_text(v_selection -> 'option_ids');
      if v_selected_count <> v_distinct_count
         or v_selected_count < v_min_selections
         or v_selected_count > v_max_selections
         or (v_selection_type = 'single' and v_selected_count > 1) then
        raise exception 'modifier_selection_invalid' using errcode = '22023';
      end if;

      for v_option_id in select value from jsonb_array_elements_text(v_selection -> 'option_ids') loop
        if v_option_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
          raise exception 'modifier_selection_invalid' using errcode = '22023';
        end if;
        select o.name, o.price_delta into v_option_name, v_option_delta
        from public.modifier_options o
        where o.id = v_option_id::uuid and o.group_id = v_group_id
          and o.tenant_id = v_tenant_id and o.is_available
        for share;
        if not found then
          raise exception 'modifier_selection_invalid' using errcode = '22023';
        end if;
        v_modifier_total := v_modifier_total + v_option_delta;
        v_snapshots := v_snapshots || jsonb_build_array(jsonb_build_object(
          'group_name', v_group_name,
          'option_name', v_option_name,
          'price_delta', v_option_delta
        ));
      end loop;
    end loop;

    -- Required groups cannot be omitted, even if the browser tampers with the payload.
    for v_group_record in
      select g.id, g.name, g.min_selections
      from public.modifier_groups g
      join public.product_modifier_groups pmg
        on pmg.group_id = g.id and pmg.tenant_id = g.tenant_id
      where g.tenant_id = v_tenant_id and pmg.product_id = v_product_id
        and g.is_active and pmg.is_active and g.is_required
      for share of g, pmg
    loop
      if not exists (
        select 1 from jsonb_array_elements(v_selections) as s(value)
        where lower(s.value ->> 'group_id') = v_group_record.id::text
      ) then
        raise exception 'modifier_selection_invalid' using errcode = '22023';
      end if;
    end loop;

    v_unit_price := v_base_price::bigint + v_modifier_total;
    if v_unit_price < 0 or v_unit_price > 2000000000 then
      raise exception 'order_total_exceeds_limit' using errcode = '22023';
    end if;
    v_line_total := v_unit_price * v_quantity;
    if v_line_total > 2000000000 then
      raise exception 'order_total_exceeds_limit' using errcode = '22023';
    end if;
    v_subtotal := v_subtotal + v_line_total;
    if v_subtotal > 2000000000 then
      raise exception 'order_total_exceeds_limit' using errcode = '22023';
    end if;

    v_priced_item := jsonb_build_object(
      'product_id', v_product_id,
      'product_name', v_product_name,
      'unit_price', v_unit_price,
      'quantity', v_quantity,
      'line_total', v_line_total,
      'options', v_snapshots,
      'note', btrim(coalesce(v_item ->> 'note', ''))
    );
    -- Keep the per-line trusted values in a local JSON array for atomic insertion below.
    if v_priced_items is null then v_priced_items := '[]'::jsonb; end if;
    v_priced_items := v_priced_items || jsonb_build_array(v_priced_item);
  end loop;

  perform pg_advisory_xact_lock(hashtextextended(v_tenant_id::text || ':' || p_phone_hash, 0));
  if (select count(*) from public.public_order_rate_limits r
      where r.tenant_id = v_tenant_id and r.phone_hash = p_phone_hash
        and r.created_at > now() - interval '10 minutes') >= 5 then
    raise exception 'order_rate_limited' using errcode = 'P0001';
  end if;
  insert into public.public_order_rate_limits(tenant_id, phone_hash)
  values (v_tenant_id, p_phone_hash);

  insert into public.orders(
    tenant_id, customer_name, customer_phone, fulfillment, table_label, note, subtotal, total,
    requested_pickup_at, due_at
  ) values (
    v_tenant_id, btrim(p_customer_name), v_phone, p_fulfillment, p_table_label,
    coalesce(p_note, ''), v_subtotal::integer, v_subtotal::integer,
    p_requested_pickup_at, v_due_at
  )
  returning id, order_number into v_order_id, v_order_number;

  insert into public.public_order_ip_limits(tenant_id, ip_hash, order_id)
  values (v_tenant_id, p_client_ip_hash, v_order_id);

  insert into public.public_order_idempotency(tenant_id, idempotency_key, request_hash, order_id)
  values (v_tenant_id, p_idempotency_key, p_request_hash, v_order_id);

  for v_priced_item in select value from jsonb_array_elements(v_priced_items) loop
    insert into public.order_items(
      order_id, tenant_id, product_id, product_name, unit_price, quantity, line_total, note
    ) values (
      v_order_id, v_tenant_id, (v_priced_item ->> 'product_id')::uuid,
      v_priced_item ->> 'product_name', (v_priced_item ->> 'unit_price')::integer,
      (v_priced_item ->> 'quantity')::integer, (v_priced_item ->> 'line_total')::integer,
      v_priced_item ->> 'note'
    )
    returning id into v_order_item_id;

    insert into public.order_item_options(
      order_item_id, tenant_id, group_name, option_name, price_delta, sort_order
    )
    select v_order_item_id, v_tenant_id,
      snapshot ->> 'group_name', snapshot ->> 'option_name',
      (snapshot ->> 'price_delta')::integer, snapshot_order.ordinality::integer
    from jsonb_array_elements(v_priced_item -> 'options') with ordinality as snapshot_order(snapshot, ordinality);
  end loop;

  return jsonb_build_object(
    'id', v_order_id,
    'order_number', v_order_number,
    'subtotal', v_subtotal::integer,
    'total', v_subtotal::integer,
    'currency', 'TWD',
    'status', 'pending',
    'requested_pickup_at', p_requested_pickup_at
  );
end;
$$;

-- Same as 20261222000400_merchant_manual_orders.sql, plus the note of each item.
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
    if length(coalesce(v_item ->> 'note', '')) > 100 then
      raise exception 'item_note_too_long' using errcode = '22023';
    end if;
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
      'quantity', v_quantity, 'options', v_options, 'note', btrim(coalesce(v_item ->> 'note', ''))));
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
      order_id, tenant_id, product_id, product_name, unit_price, quantity, line_total, note
    ) values (
      v_order.id, p_tenant_id, (v_line ->> 'product_id')::uuid, v_line ->> 'product_name',
      (v_line ->> 'unit_price')::integer, (v_line ->> 'quantity')::integer,
      (v_line ->> 'unit_price')::integer * (v_line ->> 'quantity')::integer, v_line ->> 'note'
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
