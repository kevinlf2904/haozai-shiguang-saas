-- 「餐好了通知客人」: a customer may ask, on the tracking page of one order, to get
-- one notification on this device when the store marks that order ready.
--
-- Adds one table and re-declares cleanup_public_order_retention (same argument,
-- so its grants stay). Nothing is dropped.

-- One row per order and device. The server deletes an order's rows when it sends
-- the notification or the order is cancelled; whatever is left goes after 24 hours.
create table if not exists public.order_ready_subscriptions (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  endpoint text not null check (endpoint ~ '^https://' and length(endpoint) <= 1000),
  p256dh text not null check (length(p256dh) between 1 and 200),
  auth_secret text not null check (length(auth_secret) between 1 and 100),
  created_at timestamptz not null default now(),
  unique (order_id, endpoint)
);

-- Server only, like push_subscriptions.
alter table public.order_ready_subscriptions enable row level security;
revoke all on public.order_ready_subscriptions from public, anon, authenticated;
grant select, insert, update, delete on public.order_ready_subscriptions to service_role;

-- The server works out the order's tracking link again from its checkout key.
grant select on public.public_order_idempotency to service_role;

comment on table public.order_ready_subscriptions is
  'Customer devices waiting for one order to be ready. Service-role only; deleted once used, or after 24 hours.';

-- Same as 20261109000700_checkout_retention.sql, plus the table above.
create or replace function public.cleanup_public_order_retention(p_tenant_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ip_deleted integer := 0;
  v_phone_deleted integer := 0;
  v_idempotency_deleted integer := 0;
  v_ready_deleted integer := 0;
begin
  if p_tenant_id is null then
    raise exception 'tenant_required' using errcode = '22023';
  end if;

  with stale as (
    select r.ctid from public.public_order_ip_limits r
    where r.tenant_id = p_tenant_id and r.created_at < now() - interval '24 hours'
    order by r.created_at limit 500
  )
  delete from public.public_order_ip_limits r using stale where r.ctid = stale.ctid;
  get diagnostics v_ip_deleted = row_count;

  with stale as (
    select r.ctid from public.public_order_rate_limits r
    where r.tenant_id = p_tenant_id and r.created_at < now() - interval '24 hours'
    order by r.created_at limit 500
  )
  delete from public.public_order_rate_limits r using stale where r.ctid = stale.ctid;
  get diagnostics v_phone_deleted = row_count;

  with stale as (
    select i.ctid from public.public_order_idempotency i
    where i.tenant_id = p_tenant_id and i.created_at < now() - interval '7 days'
    order by i.created_at limit 500
  )
  delete from public.public_order_idempotency i using stale where i.ctid = stale.ctid;
  get diagnostics v_idempotency_deleted = row_count;

  with stale as (
    select s.ctid from public.order_ready_subscriptions s
    join public.orders o on o.id = s.order_id
    where o.tenant_id = p_tenant_id and s.created_at < now() - interval '24 hours'
    order by s.created_at limit 500
  )
  delete from public.order_ready_subscriptions s using stale where s.ctid = stale.ctid;
  get diagnostics v_ready_deleted = row_count;

  return jsonb_build_object(
    'ip_limit_rows_deleted', v_ip_deleted,
    'phone_limit_rows_deleted', v_phone_deleted,
    'idempotency_rows_deleted', v_idempotency_deleted,
    'ready_subscription_rows_deleted', v_ready_deleted
  );
end;
$$;

comment on function public.cleanup_public_order_retention(uuid) is
  'Deletes up to 500 stale rows per table for one tenant. Rate limits and ready-notification devices: 24h; idempotency replay: 7 days. Invoked transactionally by create_public_order; service_role may also invoke it for maintenance.';
