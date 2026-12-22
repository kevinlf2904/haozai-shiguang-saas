-- 菜色照片: one optional photo per dish. The file lives in the public Storage
-- bucket product-photos; the dish keeps only its path.
--
-- The path must sit in the dish's own folder (<tenant>/<product>/<random>.jpg),
-- so a store can never point a dish at another store's file even though owners
-- and managers may update products directly through RLS.
alter table public.products
  add column if not exists photo_path text
    constraint products_photo_path_in_own_folder check (
      photo_path ~ ('^' || tenant_id::text || '/' || id::text
        || '/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.jpg$')
    );

comment on column public.products.photo_path is
  'Object path in the product-photos Storage bucket; NULL means no photo.';

-- Anyone may view a photo by its URL (the menu is public). No storage.objects
-- policy is created, so browsers can neither list, upload, replace nor delete
-- files: only the server (service_role) writes, after checking the store role.
-- Plain PostgreSQL used by the SQL tests has no storage schema; skip it there.
do $$
begin
  if to_regclass('storage.buckets') is null then
    raise notice 'storage.buckets not found: product-photos bucket was not created';
    return;
  end if;
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('product-photos', 'product-photos', true, 512000, array['image/jpeg'])
  on conflict (id) do update
    set public = excluded.public,
        file_size_limit = excluded.file_size_limit,
        allowed_mime_types = excluded.allowed_mime_types;
end;
$$;
