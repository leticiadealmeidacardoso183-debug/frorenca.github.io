create table if not exists public.products (
  id text primary key,
  name text not null,
  photo text not null default '',
  description text not null default '',
  category text not null,
  price numeric(12, 2),
  cost numeric(12, 2),
  stock integer not null check (stock >= 0),
  badge text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint products_category_check check (
    category in ('colares', 'maxi-colares', 'pulseiras', 'phone-straps', 'chaveiros', 'cintos', 'brincos', 'outros')
  ),
  constraint products_price_check check (price is null or price >= 0),
  constraint products_cost_check check (cost is null or cost >= 0)
);

create unique index if not exists products_name_case_insensitive on public.products (lower(name));

create table if not exists public.orders (
  id text primary key,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  status text not null,
  payment_method text not null,
  payment_id text not null default '',
  email text not null default '',
  phone text not null default '',
  delivery_address text not null default '',
  postal_code text not null default '',
  shipping_method text not null default 'pac',
  shipping_cents integer not null default 0 check (shipping_cents >= 0),
  merchandise_subtotal_cents integer not null default 0 check (merchandise_subtotal_cents >= 0),
  total_cents integer not null default 0 check (total_cents >= 0),
  items jsonb not null,
  stock_deducted boolean not null default false
);

create index if not exists orders_created_at_desc on public.orders (created_at desc);

alter table public.products enable row level security;
alter table public.orders enable row level security;

create or replace function public.initialize_inventory(p_items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 or jsonb_array_length(p_items) > 500 then
    raise exception 'O inventário inicial precisa conter entre 1 e 500 produtos.';
  end if;

  lock table public.products in share row exclusive mode;
  select count(*) into v_count from public.products;
  if v_count <> 0 then
    raise exception 'O inventário do banco já foi inicializado.';
  end if;

  if exists (
    select 1
    from jsonb_to_recordset(p_items) as item(
      id text, name text, photo text, description text, category text,
      price numeric, cost numeric, stock integer, badge text
    )
    where item.id is null or length(item.id) > 100
      or item.name is null or length(trim(item.name)) not between 1 and 80
      or item.photo is null or length(item.photo) > 2000000
      or item.description is null or length(item.description) > 120
      or item.category not in ('colares', 'maxi-colares', 'pulseiras', 'phone-straps', 'chaveiros', 'cintos', 'brincos', 'outros')
      or item.stock is null or item.stock < 0
      or (item.price is not null and item.price < 0)
      or (item.cost is not null and item.cost < 0)
  ) then
    raise exception 'Um ou mais produtos do inventário inicial são inválidos.';
  end if;

  insert into public.products (id, name, photo, description, category, price, cost, stock, badge)
  select item.id, trim(item.name), item.photo, item.description, item.category,
    item.price, item.cost, item.stock, coalesce(item.badge, '')
  from jsonb_to_recordset(p_items) as item(
    id text, name text, photo text, description text, category text,
    price numeric, cost numeric, stock integer, badge text
  );

  return jsonb_build_object('initialized', true, 'count', jsonb_array_length(p_items));
end;
$$;

create or replace function public.record_order(p_order jsonb, p_deduct_stock boolean default false)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_line record;
  v_product public.products%rowtype;
  v_deduct boolean := coalesce(p_deduct_stock, false);
begin
  if jsonb_typeof(p_order) <> 'object'
    or nullif(p_order->>'id', '') is null
    or length(p_order->>'id') > 100
    or jsonb_typeof(p_order->'items') <> 'array'
    or jsonb_array_length(p_order->'items') = 0
    or jsonb_array_length(p_order->'items') > 100 then
    raise exception 'Os dados do pedido são inválidos.';
  end if;

  if exists (
    select 1 from jsonb_to_recordset(p_order->'items') as item(name text, quantity integer)
    where item.name is null or length(trim(item.name)) not between 1 and 80
      or item.quantity is null or item.quantity < 1 or item.quantity > 100
  ) then
    raise exception 'Um ou mais itens do pedido são inválidos.';
  end if;

  insert into public.orders (
    id, created_at, status, payment_method, payment_id, email, phone,
    delivery_address, postal_code, shipping_method, shipping_cents,
    merchandise_subtotal_cents, total_cents, items
  ) values (
    p_order->>'id',
    coalesce(nullif(p_order->>'created_at', '')::timestamptz, now()),
    coalesce(nullif(p_order->>'status', ''), 'pending'),
    coalesce(nullif(p_order->>'payment_method', ''), 'unknown'),
    coalesce(p_order->>'payment_id', ''),
    coalesce(p_order->>'email', ''),
    coalesce(p_order->>'phone', ''),
    coalesce(p_order->>'delivery_address', ''),
    coalesce(p_order->>'postal_code', ''),
    coalesce(p_order->>'shipping_method', 'pac'),
    coalesce(nullif(p_order->>'shipping_cents', '')::integer, 0),
    coalesce(nullif(p_order->>'merchandise_subtotal_cents', '')::integer, 0),
    coalesce(nullif(p_order->>'total_cents', '')::integer, 0),
    p_order->'items'
  ) on conflict (id) do nothing;

  select * into v_order from public.orders where id = p_order->>'id' for update;
  if not found then
    raise exception 'Não foi possível registrar o pedido.';
  end if;

  if v_order.stock_deducted then
    if v_order.status = 'approved' or v_order.status = 'card-demo-simulated' then
      return jsonb_build_object('id', v_order.id, 'stockDeducted', true, 'duplicate', true);
    end if;
    if p_order->>'status' <> 'approved' and p_order->>'status' <> 'card-demo-simulated' then
      update public.orders
      set status = coalesce(nullif(p_order->>'status', ''), status),
          payment_id = coalesce(nullif(p_order->>'payment_id', ''), payment_id),
          updated_at = now()
      where id = v_order.id;
      return jsonb_build_object('id', v_order.id, 'stockDeducted', true, 'duplicate', true);
    end if;
    return jsonb_build_object('id', v_order.id, 'stockDeducted', true, 'duplicate', true);
  end if;

  if v_order.status = 'approved' and p_order->>'status' <> 'approved' then
    return jsonb_build_object('id', v_order.id, 'stockDeducted', v_order.stock_deducted, 'duplicate', true);
  end if;

  if v_deduct then
    for v_line in
      select lower(trim(item.name)) as normalized_name,
        min(trim(item.name)) as name,
        sum(item.quantity)::integer as quantity
      from jsonb_to_recordset(p_order->'items') as item(name text, quantity integer)
      group by lower(trim(item.name))
      order by lower(trim(item.name))
    loop
      select * into v_product
      from public.products
      where lower(name) = v_line.normalized_name
      for update;

      if not found then
        raise exception 'O produto "%" não existe no inventário.', v_line.name;
      end if;
      if v_product.stock < v_line.quantity then
        raise exception 'Estoque insuficiente de "%". Disponível: %.', v_product.name, v_product.stock;
      end if;

      update public.products
      set stock = stock - v_line.quantity, updated_at = now()
      where id = v_product.id;
    end loop;
  end if;

  update public.orders
  set status = coalesce(nullif(p_order->>'status', ''), status),
      payment_method = coalesce(nullif(p_order->>'payment_method', ''), payment_method),
      payment_id = coalesce(p_order->>'payment_id', payment_id),
      email = coalesce(p_order->>'email', email),
      phone = coalesce(p_order->>'phone', phone),
      delivery_address = coalesce(p_order->>'delivery_address', delivery_address),
      postal_code = coalesce(p_order->>'postal_code', postal_code),
      shipping_method = coalesce(p_order->>'shipping_method', shipping_method),
      shipping_cents = coalesce(nullif(p_order->>'shipping_cents', '')::integer, shipping_cents),
      merchandise_subtotal_cents = coalesce(nullif(p_order->>'merchandise_subtotal_cents', '')::integer, merchandise_subtotal_cents),
      total_cents = coalesce(nullif(p_order->>'total_cents', '')::integer, total_cents),
      items = p_order->'items',
      stock_deducted = v_deduct,
      updated_at = now()
  where id = v_order.id;

  return jsonb_build_object('id', v_order.id, 'stockDeducted', v_deduct, 'duplicate', false);
end;
$$;

create or replace function public.update_payment_order(p_id text, p_status text, p_payment_id text default '')
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order public.orders%rowtype;
  v_line record;
  v_product public.products%rowtype;
  v_deducted boolean;
begin
  if nullif(p_id, '') is null or length(p_id) > 100 or
    p_status not in ('approved', 'pending', 'in_process', 'authorized', 'in_mediation', 'rejected', 'cancelled') then
    raise exception 'O status do pagamento é inválido.';
  end if;

  select * into v_order from public.orders where id = p_id for update;
  if not found then
    raise exception 'Pedido de pagamento não encontrado.';
  end if;

  if v_order.status = 'approved' then
    return jsonb_build_object('id', v_order.id, 'status', v_order.status, 'stockDeducted', v_order.stock_deducted);
  end if;

  v_deducted := v_order.stock_deducted;
  if v_deducted and p_status in ('rejected', 'cancelled') then
    for v_line in
      select lower(trim(item.name)) as normalized_name,
        sum(item.quantity)::integer as quantity
      from jsonb_to_recordset(v_order.items) as item(name text, quantity integer)
      group by lower(trim(item.name))
      order by lower(trim(item.name))
    loop
      select * into v_product
      from public.products
      where lower(name) = v_line.normalized_name
      for update;
      if not found then
        raise exception 'O produto reservado não existe mais no inventário.';
      end if;
      update public.products
      set stock = stock + v_line.quantity, updated_at = now()
      where id = v_product.id;
    end loop;
    v_deducted := false;
  end if;

  update public.orders
  set status = p_status,
      payment_id = coalesce(nullif(p_payment_id, ''), payment_id),
      stock_deducted = v_deducted,
      updated_at = now()
  where id = p_id;

  return jsonb_build_object('id', p_id, 'status', p_status, 'stockDeducted', v_deducted);
end;
$$;

revoke all on function public.initialize_inventory(jsonb) from public, anon, authenticated;
revoke all on function public.record_order(jsonb, boolean) from public, anon, authenticated;
revoke all on function public.update_payment_order(text, text, text) from public, anon, authenticated;
grant execute on function public.initialize_inventory(jsonb) to service_role;
grant execute on function public.record_order(jsonb, boolean) to service_role;
grant execute on function public.update_payment_order(text, text, text) to service_role;
