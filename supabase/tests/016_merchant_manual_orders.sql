-- 「店內加單」: store members can add phone / walk-in orders at database prices,
-- only for their own store, exactly once, with the same totals as online checkout.
\set ON_ERROR_STOP on

begin;

create temporary table manual_ctx on commit drop as
select t.id as tenant_id,
  '71d0a7e0-1500-4000-8000-0000000000a1'::uuid as staff_id,
  '71d0a7e0-1500-4000-8000-0000000000a2'::uuid as outsider_id,
  (select p.id from public.products p where p.tenant_id = t.id and p.name = '白飯') as rice_id,
  (select p.id from public.products p where p.tenant_id = t.id and p.name = '燒肉飯') as pork_id,
  (select count(*) from public.public_order_ip_limits) as ip_rows,
  (select count(*) from public.public_order_rate_limits) as phone_rows
from public.tenants t where t.slug = 'laozhang';

insert into auth.users(id) select staff_id from manual_ctx union all select outsider_id from manual_ctx;
insert into public.memberships(tenant_id, user_id, role) select tenant_id, staff_id, 'staff' from manual_ctx;
insert into public.tenants(id, name, slug) values ('71d0a7e0-1500-4000-8000-0000000000b1', '別家店', 'manual-other');
insert into public.memberships(tenant_id, user_id, role)
select '71d0a7e0-1500-4000-8000-0000000000b1', outsider_id, 'owner' from manual_ctx;

insert into public.modifier_groups(id, tenant_id, name, selection_type, is_required, min_selections, max_selections)
select '71d0a7e0-1500-4000-8000-0000000000c1', tenant_id, '主食', 'single', true, 1, 1 from manual_ctx;
insert into public.modifier_options(id, tenant_id, group_id, name, price_delta)
select '71d0a7e0-1500-4000-8000-0000000000d1', tenant_id, '71d0a7e0-1500-4000-8000-0000000000c1', '升級', 30 from manual_ctx;
insert into public.product_modifier_groups(tenant_id, product_id, group_id)
select tenant_id, pork_id, '71d0a7e0-1500-4000-8000-0000000000c1' from manual_ctx;

create function pg_temp.add_order(
  p_actor uuid, p_items jsonb, p_key text, p_hash text default repeat('1', 64),
  p_source text default 'phone', p_name text default null, p_phone text default null,
  p_fulfillment public.fulfillment_type default 'takeaway', p_pickup timestamptz default null,
  p_paid boolean default false, p_completed boolean default false
) returns jsonb language sql as $$
  select public.create_merchant_order(p_actor, tenant_id, p_source, p_name, p_phone, p_fulfillment,
    null, '', p_pickup, p_paid, p_completed, p_items, ('71d0a7e0-1500-4000-8000-' || p_key)::uuid, p_hash)
  from manual_ctx
$$;

-- Runs an order that must be refused with exactly this error.
create function pg_temp.expect_refused(p_label text, p_error text, p_sql text)
returns void language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlerrm <> p_error then raise exception '%: got "%", expected "%"', p_label, sqlerrm, p_error; end if;
    return;
  end;
  raise exception '%: was accepted', p_label;
end $$;

do $$
declare
  c record;
  v_rice jsonb;
  v_mixed jsonb;
  v_result jsonb;
  v_public jsonb;
  v_order public.orders%rowtype;
  v_number bigint;
begin
  select * into c from manual_ctx;
  v_rice := jsonb_build_array(jsonb_build_object('product_id', c.rice_id, 'quantity', 2));
  v_mixed := v_rice || jsonb_build_array(jsonb_build_object('product_id', c.pork_id, 'quantity', 3,
    'selections', '[{"group_id":"71d0a7e0-1500-4000-8000-0000000000c1","option_ids":["71d0a7e0-1500-4000-8000-0000000000d1"]}]'::jsonb));

  -- Works while online ordering is paused, and nobody has to give a name or phone.
  update public.store_settings set is_accepting_orders = false, prep_time_minutes = 20 where tenant_id = c.tenant_id;
  v_result := pg_temp.add_order(c.staff_id, v_rice, '000000000001');
  select * into v_order from public.orders where id = (v_result ->> 'id')::uuid;
  if v_order.source <> 'phone' or v_order.status <> 'accepted' or v_order.payment_status <> 'unpaid'
     or v_order.customer_name <> '電話訂餐' or v_order.customer_phone <> ''
     or v_order.due_at <> now() + interval '20 minutes' or v_order.tenant_id <> c.tenant_id
     or v_order.total <> 2 * (select price from public.products where id = c.rice_id) then
    raise exception 'phone_order_stored_wrong: %', to_jsonb(v_order);
  end if;
  v_number := v_order.order_number;

  -- Sending it again returns the same order; a different order cannot reuse the key.
  if pg_temp.add_order(c.staff_id, v_rice, '000000000001') is distinct from v_result then
    raise exception 'replay_created_another_order';
  end if;
  perform pg_temp.expect_refused('key reuse', 'idempotency_key_payload_mismatch', format(
    'select pg_temp.add_order(%L, %L, %L, %L)', c.staff_id, v_mixed, '000000000001', repeat('2', 64)));

  -- Only members of this store.
  perform pg_temp.expect_refused('other store owner', 'not_a_member', format(
    'select pg_temp.add_order(%L, %L, %L)', c.outsider_id, v_rice, '000000000002'));
  perform pg_temp.expect_refused('no actor', 'not_a_member', format(
    'select pg_temp.add_order(null, %L, %L)', v_rice, '000000000002'));
  -- ... and only this store's dishes.
  perform pg_temp.expect_refused('dish of this store in another store', 'item_unavailable_or_invalid', format(
    'select public.create_merchant_order(%L, %L, ''phone'', null, null, ''takeaway'', null, '''', null, false, false, %L, %L, %L)',
    c.outsider_id, '71d0a7e0-1500-4000-8000-0000000000b1', v_rice, '71d0a7e0-1500-4000-8000-000000000003', repeat('1', 64)));

  -- Bad input, sold-out dishes and incomplete options are refused.
  perform pg_temp.expect_refused('source', 'invalid_order_source', format(
    'select pg_temp.add_order(%L, %L, %L, p_source => ''online'')', c.staff_id, v_rice, '000000000004'));
  perform pg_temp.expect_refused('phone', 'invalid_customer_phone', format(
    'select pg_temp.add_order(%L, %L, %L, p_phone => ''123'')', c.staff_id, v_rice, '000000000004'));
  perform pg_temp.expect_refused('past pickup', 'pickup_time_unavailable', format(
    'select pg_temp.add_order(%L, %L, %L, p_pickup => now() - interval ''6 minutes'')', c.staff_id, v_rice, '000000000004'));
  perform pg_temp.expect_refused('pickup on another day', 'pickup_time_unavailable', format(
    'select pg_temp.add_order(%L, %L, %L, p_pickup => now() + interval ''24 hours'')', c.staff_id, v_rice, '000000000004'));
  perform pg_temp.expect_refused('empty', 'invalid_order_items', format(
    'select pg_temp.add_order(%L, ''[]'', %L)', c.staff_id, '000000000004'));
  perform pg_temp.expect_refused('quantity', 'item_unavailable_or_invalid', format(
    'select pg_temp.add_order(%L, %L, %L)', c.staff_id, jsonb_set(v_rice, '{0,quantity}', '100'), '000000000004'));
  perform pg_temp.expect_refused('missing required option', 'modifier_selection_invalid', format(
    'select pg_temp.add_order(%L, %L, %L)', c.staff_id,
    jsonb_build_array(jsonb_build_object('product_id', c.pork_id, 'quantity', 1)), '000000000004'));
  update public.products set sold_out_on = (now() at time zone 'Asia/Taipei')::date where id = c.rice_id;
  perform pg_temp.expect_refused('sold out', 'item_sold_out', format(
    'select pg_temp.add_order(%L, %L, %L)', c.staff_id, v_rice, '000000000004'));
  update public.products set sold_out_on = null where id = c.rice_id;

  -- A walk-in customer who already has the food and paid. The refusals above used no order number.
  v_result := pg_temp.add_order(c.staff_id, v_rice, '000000000005', p_source => 'walk_in', p_fulfillment => 'dine_in',
    p_paid => true, p_completed => true);
  select * into v_order from public.orders where id = (v_result ->> 'id')::uuid;
  if v_order.source <> 'walk_in' or v_order.status <> 'completed' or v_order.payment_status <> 'paid'
     or v_order.customer_name <> '現場點餐' or v_order.due_at <> now() or v_order.order_number <> v_number + 1 then
    raise exception 'walk_in_order_stored_wrong: %', to_jsonb(v_order);
  end if;

  -- A mistyped store order can be voided even when completed, and stays voided.
  update public.orders set status = 'cancelled' where id = v_order.id;
  perform pg_temp.expect_refused('voided order reopened', 'invalid_order_status_transition', format(
    'update public.orders set status = ''completed'' where id = %L', v_order.id));

  -- Nothing above touched the limits customers share.
  if exists (select 1 from public.public_order_ip_limits r join public.orders o on o.id = r.order_id where o.source <> 'online')
     or (select count(*) from public.public_order_ip_limits) <> c.ip_rows
     or (select count(*) from public.public_order_rate_limits) <> c.phone_rows then
    raise exception 'manual_orders_used_the_online_limits';
  end if;

  -- The same cart costs the same online, with the same lines and options.
  update public.store_settings
  set is_accepting_orders = true, weekly_hours = '{}'::jsonb, closed_dates = '{}' where tenant_id = c.tenant_id;
  v_result := pg_temp.add_order(c.staff_id, v_mixed, '000000000006', p_name => '王小姐', p_phone => '0912-345-678');
  v_public := public.create_public_order('laozhang', '王小姐', '0912345678', 'takeaway', null, '', v_mixed,
    '71d0a7e0-1500-4000-8000-000000000007', repeat('3', 64), repeat('4', 64), repeat('5', 64));
  if (v_result ->> 'total')::integer <> (v_public ->> 'total')::integer or exists (
    (select product_id, product_name, unit_price, quantity, line_total, group_name, option_name, price_delta
     from public.order_items i left join public.order_item_options o on o.order_item_id = i.id where i.order_id = (v_result ->> 'id')::uuid
     except
     select product_id, product_name, unit_price, quantity, line_total, group_name, option_name, price_delta
     from public.order_items i left join public.order_item_options o on o.order_item_id = i.id where i.order_id = (v_public ->> 'id')::uuid)
  ) or (select count(*) from public.order_items where order_id = (v_result ->> 'id')::uuid) <> 2 then
    raise exception 'manual_and_online_orders_price_differently';
  end if;
  -- A completed online order still cannot be cancelled.
  update public.orders set status = 'accepted' where id = (v_public ->> 'id')::uuid;
  update public.orders set status = 'preparing' where id = (v_public ->> 'id')::uuid;
  update public.orders set status = 'ready' where id = (v_public ->> 'id')::uuid;
  perform pg_temp.expect_refused('ready online order cancelled', 'invalid_order_status_transition', format(
    'update public.orders set status = ''cancelled'' where id = %L', v_public ->> 'id'));
  update public.orders set status = 'completed' where id = (v_public ->> 'id')::uuid;
  perform pg_temp.expect_refused('completed online order cancelled', 'invalid_order_status_transition', format(
    'update public.orders set status = ''cancelled'' where id = %L', v_public ->> 'id'));
  if (select customer_phone from public.orders where id = (v_result ->> 'id')::uuid) <> '0912345678'
     or (select source from public.orders where id = (v_public ->> 'id')::uuid) <> 'online' then
    raise exception 'phone_or_source_stored_wrong';
  end if;

  if has_function_privilege('anon', 'public.create_merchant_order(uuid,uuid,text,text,text,public.fulfillment_type,text,text,timestamptz,boolean,boolean,jsonb,uuid,text)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.create_merchant_order(uuid,uuid,text,text,text,public.fulfillment_type,text,text,timestamptz,boolean,boolean,jsonb,uuid,text)', 'EXECUTE')
     or has_column_privilege('authenticated', 'public.orders', 'source', 'UPDATE') then
    raise exception 'manual_orders_must_only_be_written_by_the_server';
  end if;
end $$;

rollback;

do $$ begin raise notice 'PASS: merchant manual orders'; end $$;
