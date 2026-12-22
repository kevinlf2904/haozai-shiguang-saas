-- 「取餐時間」: the database decides which pickup times are acceptable, stores
-- the choice and the due time, and keeps callers without the argument working.
\set ON_ERROR_STOP on

begin;

-- Rule matrix with a fixed clock (2026-12-21 is a Monday, 2026-12-26 a Saturday).
do $$
declare
  v_settings public.store_settings%rowtype;
  v_off public.store_settings%rowtype;
  v_case record;
begin
  select * into v_settings from public.store_settings
  where tenant_id = (select id from public.tenants where slug = 'laozhang');
  if v_settings.pickup_interval_minutes is distinct from 15 then
    raise exception 'pickup_interval_must_default_to_15';
  end if;
  v_settings.prep_time_minutes := 20;
  v_settings.closed_dates := '{2026-12-22}';
  v_settings.weekly_hours := '{"mon":[{"open":"11:30","close":"15:00"},{"open":"17:00","close":"19:30"}],"tue":[{"open":"11:30","close":"15:00"}]}';

  for v_case in select * from (values
    ('offered time',                 '2026-12-21 14:00+08', '2026-12-21 14:30+08', true),
    ('evening slot from lunch',      '2026-12-21 14:00+08', '2026-12-21 17:30+08', true),
    ('last time before closing',     '2026-12-21 14:00+08', '2026-12-21 19:15+08', true),
    ('inside the grace period',      '2026-12-21 11:45+08', '2026-12-21 12:00+08', true),
    ('after the grace period',       '2026-12-21 11:45:01+08', '2026-12-21 12:00+08', false),
    ('kitchen not ready at opening', '2026-12-21 14:00+08', '2026-12-21 17:15+08', false),
    ('between slots',                '2026-12-21 14:00+08', '2026-12-21 16:00+08', false),
    ('at closing time',              '2026-12-21 14:00+08', '2026-12-21 15:00+08', false),
    ('off the grid',                 '2026-12-21 14:00+08', '2026-12-21 14:35+08', false),
    ('seconds off the grid',         '2026-12-21 14:00+08', '2026-12-21 14:30:01+08', false),
    ('in the past',                  '2026-12-21 14:00+08', '2026-12-21 12:00+08', false),
    ('another day',                  '2026-12-21 14:00+08', '2026-12-28 14:30+08', false),
    ('closed date',                  '2026-12-22 12:00+08', '2026-12-22 13:00+08', false),
    ('day without hours',            '2026-12-26 12:00+08', '2026-12-26 13:00+08', false),
    ('infinite timestamp',           '2026-12-21 14:00+08', 'infinity', false)
  ) as t(label, now_at, pickup_at, expected) loop
    if private.is_pickup_time_allowed(v_settings, v_case.now_at::timestamptz, v_case.pickup_at::timestamptz)
       is distinct from v_case.expected then
      raise exception 'pickup_rule_failed: %', v_case.label;
    end if;
  end loop;

  v_off := v_settings;
  v_off.pickup_interval_minutes := null;
  if private.is_pickup_time_allowed(v_off, '2026-12-21 14:00+08', '2026-12-21 14:30+08') then
    raise exception 'pickup_time_accepted_while_turned_off';
  end if;
  v_off := v_settings;
  v_off.weekly_hours := '{}';
  if not private.is_pickup_time_allowed(v_off, '2026-12-26 22:50+08', '2026-12-26 23:45+08')
     or private.is_pickup_time_allowed(v_off, '2026-12-26 23:50+08', '2026-12-27 00:15+08') then
    raise exception 'pickup_rule_failed: store without configured hours';
  end if;
  v_off.weekly_hours := '{"mon":[{"open":"25:99","close":"late"}]}';
  if private.is_pickup_time_allowed(v_off, '2026-12-21 14:00+08', '2026-12-21 14:30+08') then
    raise exception 'pickup_rule_failed: unreadable hours must count as closed';
  end if;

  if has_function_privilege('anon', 'private.is_pickup_time_allowed(public.store_settings,timestamptz,timestamptz)', 'EXECUTE')
     or has_function_privilege('authenticated', 'private.is_pickup_time_allowed(public.store_settings,timestamptz,timestamptz)', 'EXECUTE') then
    raise exception 'pickup_rule_function_must_not_be_executable_by_api_roles';
  end if;
  if has_column_privilege('authenticated', 'public.orders', 'requested_pickup_at', 'UPDATE')
     or has_column_privilege('authenticated', 'public.orders', 'due_at', 'UPDATE') then
    raise exception 'merchants_must_not_rewrite_pickup_times_directly';
  end if;
  if (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'create_public_order') <> 1 then
    raise exception 'create_public_order_must_have_one_signature';
  end if;
end $$;

-- Checkout. now() is the real clock here, so the store gets no configured hours
-- and the interval grid decides; the last part of the evening has no free time.
do $$
declare
  v_tenant uuid;
  v_items jsonb;
  v_result jsonb;
  v_replay jsonb;
  v_order public.orders%rowtype;
  v_pickup timestamptz;
  v_number bigint;
  v_rejected boolean := false;
begin
  select id into v_tenant from public.tenants where slug = 'laozhang';
  update public.store_settings
  set is_accepting_orders = true, weekly_hours = '{}'::jsonb, closed_dates = '{}', prep_time_minutes = 20
  where tenant_id = v_tenant;
  v_items := '[{"product_name":"白飯","category_name":"飯類","quantity":1}]'::jsonb;

  -- Without the new argument (code deployed before this migration): 盡快.
  v_result := public.create_public_order(
    p_tenant_slug => 'laozhang', p_customer_name => '取餐測試', p_customer_phone => '0933000001',
    p_fulfillment => 'takeaway', p_table_label => null, p_note => '', p_items => v_items,
    p_idempotency_key => '61d0a7e0-1400-4000-8000-000000000001',
    p_client_ip_hash => repeat('4',64), p_phone_hash => repeat('5',64), p_request_hash => repeat('6',64));
  select * into v_order from public.orders where id = (v_result ->> 'id')::uuid;
  if v_order.requested_pickup_at is not null or v_order.due_at is distinct from now() + interval '20 minutes' then
    raise exception 'asap_order_has_wrong_pickup_or_due_time';
  end if;
  v_number := v_order.order_number;

  -- A time that cannot be met is refused without using an order number.
  begin
    perform public.create_public_order(
      'laozhang', '取餐測試', '0933000002', 'takeaway', null, '', v_items,
      '61d0a7e0-1400-4000-8000-000000000002', repeat('4',64), repeat('7',64), repeat('8',64),
      now() - interval '1 hour');
  exception when sqlstate '22023' then
    if sqlerrm <> 'pickup_time_unavailable' then raise; end if;
    v_rejected := true;
  end;
  if not v_rejected then raise exception 'impossible_pickup_time_was_accepted'; end if;

  -- Dine-in ignores a pickup time instead of failing.
  v_result := public.create_public_order(
    'laozhang', '取餐測試', '0933000003', 'dine_in', 'A1', '', v_items,
    '61d0a7e0-1400-4000-8000-000000000003', repeat('4',64), repeat('9',64), repeat('a',64),
    now() - interval '1 hour');
  select * into v_order from public.orders where id = (v_result ->> 'id')::uuid;
  if v_order.requested_pickup_at is not null or v_order.due_at is null then
    raise exception 'dine_in_order_must_not_store_a_pickup_time';
  end if;
  if v_order.order_number <> v_number + 1 then
    raise exception 'refused_pickup_time_skipped_an_order_number';
  end if;

  -- A valid time is stored, returned, and returned again on an idempotent replay.
  v_pickup := date_bin('15 minutes', now() + interval '34 minutes 59 seconds', '2026-01-01 00:00+08');
  if (v_pickup at time zone 'Asia/Taipei')::date = (now() at time zone 'Asia/Taipei')::date then
    v_result := public.create_public_order(
      'laozhang', '取餐測試', '0933000004', 'takeaway', null, '', v_items,
      '61d0a7e0-1400-4000-8000-000000000004', repeat('4',64), repeat('b',64), repeat('c',64), v_pickup);
    select * into v_order from public.orders where id = (v_result ->> 'id')::uuid;
    if v_order.requested_pickup_at is distinct from v_pickup or v_order.due_at is distinct from v_pickup
       or (v_result ->> 'requested_pickup_at')::timestamptz is distinct from v_pickup then
      raise exception 'chosen_pickup_time_was_not_stored';
    end if;
    -- The replay must succeed even if the store has since stopped offering times.
    update public.store_settings set pickup_interval_minutes = null where tenant_id = v_tenant;
    v_replay := public.create_public_order(
      'laozhang', '取餐測試', '0933000004', 'takeaway', null, '', v_items,
      '61d0a7e0-1400-4000-8000-000000000004', repeat('4',64), repeat('b',64), repeat('c',64), v_pickup);
    if v_replay is distinct from v_result then raise exception 'pickup_replay_differs'; end if;
  else
    raise notice 'SKIP: no pickup time left before Taipei midnight';
  end if;
end $$;

rollback;

do $$ begin raise notice 'PASS: order pickup time'; end $$;
