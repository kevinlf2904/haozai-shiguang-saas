-- Order limit per network: orders the store has accepted free up the smaller
-- limit, pending and cancelled ones do not, and the total stays capped.
\set ON_ERROR_STOP on

begin;

create function pg_temp.place_order(p_n integer, p_network text) returns uuid
language sql as $$
  select (public.create_public_order(
    'laozhang', '店內點餐測試', '09' || lpad(p_n::text, 8, '0'), 'dine_in', (p_n % 12 + 1)::text, '',
    '[{"product_name":"白飯","category_name":"飯類","quantity":1}]'::jsonb,
    ('15151515-1515-4151-8151-' || lpad(p_n::text, 12, '0'))::uuid,
    p_network, lpad(p_n::text, 64, 'd'), repeat('d', 64)
  ) ->> 'id')::uuid
$$;

create function pg_temp.is_blocked(p_n integer, p_network text) returns boolean
language plpgsql as $$
begin
  perform pg_temp.place_order(p_n, p_network);
  return false;
exception when sqlstate 'P0001' then
  if sqlerrm <> 'order_ip_rate_limited' then raise; end if;
  return true;
end $$;

do $$
declare
  v_tenant uuid := (select id from public.tenants where slug = 'laozhang');
  v_wifi text := repeat('a1', 32);
  v_other text := repeat('b2', 32);
  v_first uuid;
  v_second uuid;
  v_order uuid;
  v_other_store uuid;
  v_status public.order_status;
  i integer;
begin
  -- The seed store has no configured hours, so it is open at any time.
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'create_public_order') <> 1 then
    raise exception 'create_public_order_must_have_one_signature';
  end if;
  if has_table_privilege('anon', 'public.public_order_ip_limits', 'SELECT')
     or has_table_privilege('authenticated', 'public.public_order_ip_limits', 'SELECT') then
    raise exception 'api_roles_must_not_read_network_limits';
  end if;

  -- 30 waiting orders fit, more than the previous total of 20; the 31st does not.
  v_first := pg_temp.place_order(1, v_wifi);
  v_second := pg_temp.place_order(2, v_wifi);
  for i in 3..30 loop perform pg_temp.place_order(i, v_wifi); end loop;
  if not pg_temp.is_blocked(31, v_wifi) then raise exception 'waiting_orders_were_not_limited'; end if;
  if (select count(*) from public.public_order_ip_limits where ip_hash = v_wifi and order_id is not null) <> 30 then
    raise exception 'network_rows_must_point_to_their_orders';
  end if;
  -- Another network is not affected.
  if pg_temp.is_blocked(1001, v_other) then raise exception 'other_network_was_limited'; end if;

  -- A replay of a stored order is answered even while the network is limited.
  if pg_temp.place_order(1, v_wifi) <> v_first then raise exception 'replay_failed_while_limited'; end if;

  -- Each accepted order frees one place, and only one.
  update public.orders set status = 'accepted' where id = v_first;
  if pg_temp.is_blocked(31, v_wifi) then raise exception 'accepted_order_still_counted'; end if;
  if not pg_temp.is_blocked(32, v_wifi) then raise exception 'one_acceptance_freed_too_much'; end if;

  -- The place stays free in every later status: the same 30 orders are waiting,
  -- so one more acceptance must always leave room for exactly one more order.
  i := 32;
  foreach v_status in array array['preparing', 'ready', 'completed']::public.order_status[] loop
    update public.orders set status = v_status where id = v_first;
    if not pg_temp.is_blocked(i, v_wifi) then raise exception 'later_status_freed_too_much: %', v_status; end if;
    select r.order_id into v_order from public.public_order_ip_limits r
    join public.orders o on o.id = r.order_id
    where r.ip_hash = v_wifi and o.status = 'pending' and o.id <> v_second limit 1;
    update public.orders set status = 'accepted' where id = v_order;
    if pg_temp.is_blocked(i, v_wifi) then raise exception 'later_status_was_counted: %', v_status; end if;
    i := i + 1;
  end loop;

  -- Cancelling does not free a place; cancelling an accepted order takes it back.
  update public.orders set status = 'cancelled' where id = v_second;
  if not pg_temp.is_blocked(i, v_wifi) then raise exception 'cancelled_order_freed_a_place'; end if;
  update public.orders set status = 'cancelled' where id = v_order;
  if (select count(*) from public.public_order_ip_limits r join public.orders o on o.id = r.order_id
      where r.ip_hash = v_wifi and o.status in ('pending', 'cancelled')) <> 31 then
    raise exception 'unexpected_waiting_order_count';
  end if;
  select r.order_id into v_order from public.public_order_ip_limits r
  join public.orders o on o.id = r.order_id
  where r.ip_hash = v_wifi and o.status = 'pending' limit 1;
  update public.orders set status = 'accepted' where id = v_order;
  if not pg_temp.is_blocked(i, v_wifi) then raise exception 'cancelled_after_acceptance_was_not_counted'; end if;

  -- A deleted order keeps its row and still counts as not accepted.
  delete from public.orders where id = v_second;
  if not pg_temp.is_blocked(i, v_wifi) then raise exception 'deleted_order_freed_a_place'; end if;

  -- With every order accepted at once, the total cap of 120 still applies.
  update public.orders o set status = 'accepted'
  from public.public_order_ip_limits r where r.order_id = o.id and r.ip_hash = v_wifi and o.status = 'pending';
  for i in 35..120 loop
    v_order := pg_temp.place_order(i, v_wifi);
    update public.orders set status = 'accepted' where id = v_order;
  end loop;
  if (select count(*) from public.public_order_ip_limits where ip_hash = v_wifi) <> 120 then
    raise exception 'unexpected_network_row_count';
  end if;
  if not pg_temp.is_blocked(121, v_wifi) then raise exception 'total_was_not_limited'; end if;

  -- The limits belong to one store: another store's orders from this network do not count.
  insert into public.tenants(name, slug) values ('限流隔離測試店', 'limit-isolation') returning id into v_other_store;
  insert into public.public_order_ip_limits(tenant_id, ip_hash)
  select v_other_store, repeat('e5', 32) from generate_series(1, 120);
  if pg_temp.is_blocked(1003, repeat('e5', 32)) then raise exception 'other_store_was_counted'; end if;

  -- Rows leave the window after 10 minutes.
  update public.public_order_ip_limits set created_at = now() - interval '11 minutes' where ip_hash = v_wifi;
  if pg_temp.is_blocked(121, v_wifi) then raise exception 'expired_rows_still_counted'; end if;

  -- Rows from before this change (no order) count as not accepted.
  insert into public.public_order_ip_limits(tenant_id, ip_hash)
  select v_tenant, repeat('c3', 32) from generate_series(1, 30);
  if not pg_temp.is_blocked(1002, repeat('c3', 32)) then raise exception 'older_rows_were_ignored'; end if;
end $$;

rollback;

\echo 'PASS: order limit per network'
