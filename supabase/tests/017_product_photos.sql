-- 菜色照片: a dish can only point at a file in its own store's and own folder.
\set ON_ERROR_STOP on

begin;

do $$
declare
  v_dish record;
  v_file constant text := '61d0a7e0-1600-4000-8000-000000000001.jpg';
  v_path text;
begin
  select p.id, p.tenant_id into v_dish from public.products p
  join public.tenants t on t.id = p.tenant_id where t.slug = 'laozhang' and p.name = '白飯';

  update public.products set photo_path = v_dish.tenant_id || '/' || v_dish.id || '/' || v_file where id = v_dish.id;
  foreach v_path in array array[
    gen_random_uuid() || '/' || v_dish.id || '/' || v_file,
    v_dish.tenant_id || '/' || gen_random_uuid() || '/' || v_file,
    v_dish.tenant_id || '/' || v_dish.id || '/../' || v_file,
    v_dish.tenant_id || '/' || v_dish.id || '/photo.jpg',
    v_dish.tenant_id || '/' || v_dish.id || '/' || v_file || E'\nx',
    replace(v_dish.tenant_id || '/' || v_dish.id || '/' || v_file, '.jpg', '.svg'),
    ''
  ] loop
    begin
      update public.products set photo_path = v_path where id = v_dish.id;
    exception when check_violation then continue;
    end;
    raise exception 'photo_path_was_accepted: %', v_path;
  end loop;

  set local role anon;
  if (select photo_path from public.products where id = v_dish.id) is null then
    raise exception 'photo_path_must_be_readable_on_the_public_menu';
  end if;
  reset role;
  update public.products set photo_path = null where id = v_dish.id;
end $$;

rollback;

do $$ begin raise notice 'PASS: product photos'; end $$;
