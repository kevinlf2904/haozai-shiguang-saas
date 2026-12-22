-- 「今日售完」: a dish sold out today stays readable on the public menu but the
-- database rejects any checkout line for it; yesterday's mark has no effect.
\set ON_ERROR_STOP on

begin;

do $$
declare
  v_tenant uuid;
  v_product uuid;
  v_other uuid;
  v_today date := (now() at time zone 'Asia/Taipei')::date;
  v_rejected boolean := false;
  v_result jsonb;
  v_previous_number bigint;
begin
  select id into v_tenant from public.tenants where slug = 'laozhang';
  if v_tenant is null then raise exception 'pilot_tenant_missing'; end if;

  -- Clear any operating-hours restriction so this test only checks sold-out logic.
  update public.store_settings
  set is_accepting_orders = true, weekly_hours = '{}'::jsonb, closed_dates = '{}'
  where tenant_id = v_tenant;

  select p.id into v_product from public.products p
  join public.categories c on c.id = p.category_id
  where p.tenant_id = v_tenant and p.name = '白飯' and c.name = '飯類';
  select p.id into v_other from public.products p
  where p.tenant_id = v_tenant and p.is_available and p.id <> v_product
    and not exists (select 1 from public.product_modifier_groups g where g.product_id = p.id and g.is_active)
  limit 1;
  if v_product is null or v_other is null then raise exception 'pilot_products_missing'; end if;

  update public.products set sold_out_on = v_today where id = v_product;

  -- Still visible to anonymous storefront readers, with the marker.
  set local role anon;
  if not exists (select 1 from public.products where id = v_product and sold_out_on = v_today) then
    raise exception 'sold_out_dish_must_stay_on_public_menu';
  end if;
  reset role;

  begin
    perform public.create_public_order(
      'laozhang', '售完測試', '0922000001', 'takeaway', null, '',
      jsonb_build_array(jsonb_build_object('product_id', v_product, 'quantity', 1)),
      '51d0a7e0-1300-4000-8000-000000000001'::uuid, repeat('4',64), repeat('5',64), repeat('6',64)
    );
  exception when sqlstate '22023' then
    if sqlerrm <> 'item_sold_out' then raise; end if;
    v_rejected := true;
  end;
  if not v_rejected then raise exception 'sold_out_dish_was_orderable'; end if;

  -- A mixed cart is rejected as a whole: no partial order is created.
  v_rejected := false;
  begin
    perform public.create_public_order(
      'laozhang', '售完測試', '0922000002', 'takeaway', null, '',
      jsonb_build_array(
        jsonb_build_object('product_id', v_other, 'quantity', 1),
        jsonb_build_object('product_id', v_product, 'quantity', 1)),
      '51d0a7e0-1300-4000-8000-000000000002'::uuid, repeat('4',64), repeat('7',64), repeat('8',64)
    );
  exception when sqlstate '22023' then
    v_rejected := true;
  end;
  if not v_rejected then raise exception 'mixed_cart_with_sold_out_dish_was_orderable'; end if;
  if exists (select 1 from public.orders where customer_name = '售完測試') then
    raise exception 'sold_out_rejection_left_a_partial_order';
  end if;

  -- Other dishes still order normally while one dish is sold out.
  v_result := public.create_public_order(
    'laozhang', '售完測試', '0922000003', 'takeaway', null, '',
    jsonb_build_array(jsonb_build_object('product_id', v_other, 'quantity', 1)),
    '51d0a7e0-1300-4000-8000-000000000003'::uuid, repeat('4',64), repeat('9',64), repeat('a',64)
  );
  if v_result ->> 'id' is null then raise exception 'other_dish_checkout_failed'; end if;
  v_previous_number := (v_result ->> 'order_number')::bigint;

  -- A refused checkout must not consume an order number.
  v_rejected := false;
  begin
    perform public.create_public_order(
      'laozhang', '售完測試', '0922000005', 'takeaway', null, '',
      jsonb_build_array(jsonb_build_object('product_id', v_product, 'quantity', 1)),
      '51d0a7e0-1300-4000-8000-000000000005'::uuid, repeat('4',64), repeat('d',64), repeat('e',64)
    );
  exception when sqlstate '22023' then
    if sqlerrm <> 'item_sold_out' then raise; end if;
    v_rejected := true;
  end;
  if not v_rejected then raise exception 'sold_out_dish_was_orderable_second_time'; end if;

  -- Yesterday's mark has expired: the dish is orderable again today.
  update public.products set sold_out_on = v_today - 1 where id = v_product;
  v_result := public.create_public_order(
    'laozhang', '售完測試', '0922000004', 'takeaway', null, '',
    jsonb_build_array(jsonb_build_object('product_id', v_product, 'quantity', 1)),
    '51d0a7e0-1300-4000-8000-000000000004'::uuid, repeat('4',64), repeat('b',64), repeat('c',64)
  );
  if v_result ->> 'id' is null then raise exception 'expired_sold_out_mark_still_blocked_checkout'; end if;
  if (v_result ->> 'order_number')::bigint <> v_previous_number + 1 then
    raise exception 'refused_sold_out_checkout_skipped_an_order_number: % then %', v_previous_number, v_result ->> 'order_number';
  end if;

  -- The trigger still guards any other path that inserts order lines.
  update public.products set sold_out_on = v_today where id = v_product;
  v_rejected := false;
  begin
    insert into public.order_items(order_id, tenant_id, product_id, product_name, unit_price, quantity, line_total)
    values ((v_result ->> 'id')::uuid, v_tenant, v_product, '白飯', 10, 1, 10);
  exception when sqlstate '22023' then
    if sqlerrm <> 'item_sold_out' then raise; end if;
    v_rejected := true;
  end;
  if not v_rejected then raise exception 'sold_out_trigger_did_not_guard_order_items'; end if;

  if has_function_privilege('anon', 'private.reject_sold_out_order_items()', 'EXECUTE')
     or has_function_privilege('authenticated', 'private.reject_sold_out_order_items()', 'EXECUTE')
     or has_function_privilege('public', 'private.reject_sold_out_order_items()', 'EXECUTE') then
    raise exception 'sold_out_trigger_function_must_not_be_executable_by_api_roles';
  end if;
end $$;

rollback;

do $$ begin raise notice 'PASS: product sold out today'; end $$;
