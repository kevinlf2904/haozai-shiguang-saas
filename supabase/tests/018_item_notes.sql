-- 「單品備註」: both order functions store the note of each dish, keep two lines of
-- the same dish apart, refuse a note that is too long, and still work without one.
\set ON_ERROR_STOP on

begin;

create temporary table note_ctx on commit drop as
select t.id as tenant_id, '71d0a7e0-1800-4000-8000-0000000000a1'::uuid as staff_id,
  (select p.id from public.products p where p.tenant_id = t.id and p.name = '白飯') as rice_id
from public.tenants t where t.slug = 'laozhang';

insert into auth.users(id) select staff_id from note_ctx;
insert into public.memberships(tenant_id, user_id, role) select tenant_id, staff_id, 'staff' from note_ctx;
update public.store_settings set is_accepting_orders = true, weekly_hours = '{}'::jsonb, closed_dates = '{}'
where tenant_id = (select tenant_id from note_ctx);

create function pg_temp.order_online(p_items jsonb, p_key text) returns uuid language sql as $$
  select (public.create_public_order('laozhang', '備註測試', '0912345678', 'takeaway', null, '整張單', p_items,
    ('71d0a7e0-1800-4000-8000-' || p_key)::uuid, repeat('6', 64), repeat('7', 64), repeat('8', 64)) ->> 'id')::uuid
$$;
create function pg_temp.order_in_store(p_items jsonb, p_key text) returns uuid language sql as $$
  select (public.create_merchant_order(staff_id, tenant_id, 'phone', null, null, 'takeaway', null, '整張單', null, false, false,
    p_items, ('71d0a7e0-1800-4000-8000-' || p_key)::uuid, repeat('8', 64)) ->> 'id')::uuid from note_ctx
$$;

do $$
declare
  v_rice uuid := (select rice_id from note_ctx);
  v_items jsonb;
  v_plain jsonb;
  v_id uuid;
  v_fn text;
  v_n integer := 0;
begin
  v_items := jsonb_build_array(
    jsonb_build_object('product_id', v_rice, 'quantity', 1, 'note', '  不要蔥 '),
    jsonb_build_object('product_id', v_rice, 'quantity', 2, 'note', repeat('字', 100)),
    jsonb_build_object('product_id', v_rice, 'quantity', 3));
  v_plain := jsonb_build_array(jsonb_build_object('product_id', v_rice, 'quantity', 1));

  foreach v_fn in array array['pg_temp.order_online', 'pg_temp.order_in_store'] loop
    v_n := v_n + 1;
    execute format('select %s(%L, %L)', v_fn, v_items, '00000000001' || v_n) into v_id;
    if (select array_agg(note order by quantity) from public.order_items where order_id = v_id)
         is distinct from array['不要蔥', repeat('字', 100), '']
       or (select note from public.orders where id = v_id) <> '整張單' then
      raise exception '%: notes stored wrong', v_fn;
    end if;
    execute format('select %s(%L, %L)', v_fn, v_plain, '00000000002' || v_n) into v_id;
    if (select note from public.order_items where order_id = v_id) <> '' then raise exception '%: default note', v_fn; end if;

    begin
      execute format('select %s(%L, %L)', v_fn, jsonb_set(v_items, '{1,note}', to_jsonb(repeat('字', 101))), '00000000003' || v_n);
      raise exception '%: long note was accepted', v_fn;
    exception when others then
      if sqlerrm <> 'item_note_too_long' then raise; end if;
    end;
  end loop;

  -- Re-declaring the functions must not have opened them to the browser.
  if has_function_privilege('anon', 'public.create_public_order(text,text,text,public.fulfillment_type,text,text,jsonb,uuid,text,text,text,timestamptz)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.create_public_order(text,text,text,public.fulfillment_type,text,text,jsonb,uuid,text,text,text,timestamptz)', 'EXECUTE')
     or has_function_privilege('authenticated', 'public.create_merchant_order(uuid,uuid,text,text,text,public.fulfillment_type,text,text,timestamptz,boolean,boolean,jsonb,uuid,text)', 'EXECUTE')
     or has_column_privilege('authenticated', 'public.order_items', 'note', 'UPDATE')
     or has_column_privilege('anon', 'public.order_items', 'note', 'SELECT') then
    raise exception 'item_notes_must_only_be_written_by_the_server';
  end if;
  if (select count(*) from pg_proc where proname in ('create_public_order', 'create_merchant_order')) <> 2 then
    raise exception 'an_order_function_was_duplicated';
  end if;
end $$;

rollback;

do $$ begin raise notice 'PASS: item notes'; end $$;
