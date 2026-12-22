-- Devices waiting for one order: server only, one row per device, gone with the
-- order, and cleaned up after 24 hours together with the other short-lived rows.
\set ON_ERROR_STOP on

begin;

do $$
declare
  r text;
  p text;
  v_tenant uuid := (select id from public.tenants where slug = 'laozhang');
  v_order uuid;
  v_other uuid;
  v_result jsonb;
begin
  foreach r in array array['anon', 'authenticated'] loop
    foreach p in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE'] loop
      if has_table_privilege(r, 'public.order_ready_subscriptions', p) then
        raise exception '% must not have % on order_ready_subscriptions', r, p;
      end if;
    end loop;
    if has_function_privilege(r, 'public.cleanup_public_order_retention(uuid)', 'EXECUTE') then
      raise exception '% must not run the cleanup', r;
    end if;
  end loop;
  if not has_table_privilege('service_role', 'public.public_order_idempotency', 'SELECT')
     or has_table_privilege('authenticated', 'public.public_order_idempotency', 'SELECT') then
    raise exception 'checkout_keys_are_for_the_server_only';
  end if;
  if not has_function_privilege('service_role', 'public.cleanup_public_order_retention(uuid)', 'EXECUTE') then
    raise exception 'service_role_lost_the_cleanup';
  end if;

  insert into public.orders(tenant_id, customer_name, customer_phone, fulfillment, subtotal, total)
  values (v_tenant, '通知測試', '0933333333', 'takeaway', 100, 100) returning id into v_order;
  insert into public.orders(tenant_id, customer_name, customer_phone, fulfillment, subtotal, total)
  values (v_tenant, '通知測試', '0933333333', 'takeaway', 100, 100) returning id into v_other;

  set local role service_role;
  insert into public.order_ready_subscriptions(order_id, endpoint, p256dh, auth_secret, created_at) values
    (v_order, 'https://push.example.test/fresh', 'k', 'a', now() - interval '23 hours'),
    (v_order, 'https://push.example.test/stale', 'k', 'a', now() - interval '25 hours'),
    -- The same phone may wait for two orders.
    (v_other, 'https://push.example.test/fresh', 'k', 'a', now());
  begin
    insert into public.order_ready_subscriptions(order_id, endpoint, p256dh, auth_secret)
    values (v_order, 'https://push.example.test/fresh', 'k', 'a');
    raise exception 'a device was stored twice for one order';
  exception when unique_violation then null;
  end;
  begin
    insert into public.order_ready_subscriptions(order_id, endpoint, p256dh, auth_secret)
    values (v_order, 'http://insecure.example.test/x', 'k', 'a');
    raise exception 'non_https_endpoint_was_allowed';
  exception when check_violation then null;
  end;

  v_result := public.cleanup_public_order_retention(v_tenant);
  if (v_result ->> 'ready_subscription_rows_deleted')::integer <> 1
     or (select count(*) from public.order_ready_subscriptions where order_id = v_order) <> 1
     or not exists (select 1 from public.order_ready_subscriptions where order_id = v_other) then
    raise exception 'cleanup removed the wrong devices: %', v_result;
  end if;
  reset role;

  delete from public.orders where id = v_order;
  if exists (select 1 from public.order_ready_subscriptions where order_id = v_order) then
    raise exception 'devices_outlived_their_order';
  end if;
end $$;

rollback;

do $$ begin raise notice 'PASS: order ready notifications'; end $$;
