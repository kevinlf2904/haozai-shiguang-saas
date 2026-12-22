-- 「客人自己取消」 and 「店家公告」.
--
-- Adds one column on orders and two on store_settings. Nothing is dropped, no
-- existing row changes, and no function is re-declared.

-- Set by the server together with status = 'cancelled' when the customer cancels
-- from the tracking page; empty when the store cancelled. Store members can only
-- update status and payment_status, so nobody can mark this from the browser.
alter table public.orders
  add column if not exists customer_cancelled_at timestamptz
    constraint orders_customer_cancelled_status check (customer_cancelled_at is null or status = 'cancelled');

comment on column public.orders.customer_cancelled_at is
  'When the customer cancelled this order before the store accepted it; NULL otherwise.';

grant select, update on public.orders to service_role;

-- One line above the menu. Same length as MAX_ANNOUNCEMENT in src/lib/announcement.mjs.
-- Reading and writing follow the policies store_settings already has.
alter table public.store_settings
  add column if not exists announcement text not null default ''
    constraint store_settings_announcement_length check (length(announcement) <= 60),
  add column if not exists announcement_until date;

comment on column public.store_settings.announcement is
  'One line shown above the menu; empty for none.';
comment on column public.store_settings.announcement_until is
  'Last Taipei date the announcement is shown; NULL keeps it until the store removes it.';
