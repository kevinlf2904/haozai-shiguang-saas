-- 「客人自己取消」: only the server can record it, only on a cancelled order, and only
-- one of accept and cancel succeeds. 「店家公告」: short, public to read, managers write.
\set ON_ERROR_STOP on

begin;

create temporary table cancel_ctx on commit drop as
select t.id as tenant_id, '71d0a7e0-2000-4000-8000-0000000000a1'::uuid as manager_id,
  '71d0a7e0-2000-4000-8000-0000000000a2'::uuid as staff_id
from public.tenants t where t.slug = 'laozhang';
grant select on cancel_ctx to anon, authenticated, service_role;

insert into auth.users(id) select manager_id from cancel_ctx union all select staff_id from cancel_ctx;
insert into public.memberships(tenant_id, user_id, role)
select tenant_id, manager_id, 'manager'::public.member_role from cancel_ctx
union all select tenant_id, staff_id, 'staff' from cancel_ctx;

do $$
declare
  v_tenant uuid := (select tenant_id from cancel_ctx);
  v_order uuid;
  v_rows integer;
  v_status text;
begin
  if has_column_privilege('authenticated', 'public.orders', 'customer_cancelled_at', 'UPDATE')
     or has_column_privilege('anon', 'public.orders', 'customer_cancelled_at', 'SELECT')
     or not has_column_privilege('authenticated', 'public.orders', 'customer_cancelled_at', 'SELECT')
     or not has_column_privilege('service_role', 'public.orders', 'customer_cancelled_at', 'UPDATE') then
    raise exception 'only_the_server_may_record_a_customer_cancellation';
  end if;

  insert into public.orders(tenant_id, customer_name, customer_phone, fulfillment, subtotal, total)
  values (v_tenant, '取消測試', '0944444444', 'takeaway', 100, 100) returning id into v_order;
  begin
    update public.orders set customer_cancelled_at = now() where id = v_order;
    raise exception 'a_waiting_order_was_marked_as_cancelled_by_the_customer';
  exception when check_violation then null;
  end;

  set local role service_role;
  -- The update of /api/orders/[token]/cancel, after the store was faster.
  foreach v_status in array array['accepted', 'preparing', 'ready', 'completed'] loop
    update public.orders set status = v_status::public.order_status where id = v_order;
    update public.orders set status = 'cancelled', customer_cancelled_at = now()
    where id = v_order and status = 'pending' and payment_status = 'unpaid';
    get diagnostics v_rows = row_count;
    if v_rows <> 0 then raise exception 'cancelled after %', v_status; end if;
  end loop;
  reset role;

  insert into public.orders(tenant_id, customer_name, customer_phone, fulfillment, subtotal, total)
  values (v_tenant, '取消測試', '0944444444', 'takeaway', 100, 100) returning id into v_order;
  set local role service_role;
  update public.orders set status = 'cancelled', customer_cancelled_at = now()
  where id = v_order and status = 'pending' and payment_status = 'unpaid';
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then raise exception 'a_waiting_order_could_not_be_cancelled'; end if;
  begin
    update public.orders set status = 'accepted' where id = v_order;
    raise exception 'a_cancelled_order_was_accepted';
  exception when check_violation then null;
  end;
  reset role;

  if (select announcement || coalesce(announcement_until::text, '') from public.store_settings where tenant_id = v_tenant) <> '' then
    raise exception 'a_store_started_with_an_announcement';
  end if;
  update public.store_settings set announcement = repeat('字', 60) where tenant_id = v_tenant;
  begin
    update public.store_settings set announcement = repeat('字', 61) where tenant_id = v_tenant;
    raise exception 'a_long_announcement_was_accepted';
  exception when check_violation then null;
  end;
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub', (select staff_id::text from cancel_ctx), true);
do $$
begin
  update public.store_settings set announcement = '店員改的' where tenant_id = (select tenant_id from cancel_ctx);
  if found then raise exception 'staff_changed_the_announcement'; end if;
end $$;
select set_config('request.jwt.claim.sub', (select manager_id::text from cancel_ctx), true);
do $$
begin
  update public.store_settings set announcement = '今天滷味提早賣完', announcement_until = current_date
  where tenant_id = (select tenant_id from cancel_ctx);
  if not found then raise exception 'a_manager_could_not_change_the_announcement'; end if;
end $$;
reset role;

set local role anon;
do $$
begin
  if (select announcement from public.store_settings where tenant_id = (select tenant_id from cancel_ctx)) <> '今天滷味提早賣完' then
    raise exception 'customers_cannot_read_the_announcement';
  end if;
end $$;
reset role;

rollback;

do $$ begin raise notice 'PASS: customer cancellation and announcement'; end $$;
