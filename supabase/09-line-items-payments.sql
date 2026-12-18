-- =====================================================================
--  UPDATE 09: Estimate line items + payments
--  - estimate_items: the line items on an estimate (typed in or imported from QuickBooks)
--  - estimate_payments: payments received, and which line items each one paid for
--  Bosses only, like estimates. Safe to run more than once.
-- =====================================================================

create table if not exists public.estimate_items (
  id          uuid primary key default gen_random_uuid(),
  estimate_id uuid not null references public.estimates(id) on delete cascade,
  sort_order  double precision not null default 0,
  name        text not null,
  description text,
  qty         numeric(12,3) not null default 1,
  rate        numeric(12,2) not null default 0,
  amount      numeric(12,2) not null default 0,
  source      text not null default 'manual',      -- 'manual' or 'quickbooks'
  created_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists estimate_items_est_idx on public.estimate_items(estimate_id);

create table if not exists public.estimate_payments (
  id          uuid primary key default gen_random_uuid(),
  estimate_id uuid not null references public.estimates(id) on delete cascade,
  amount      numeric(12,2) not null check (amount > 0),
  method      text,
  paid_on     date not null default current_date,
  reference   text,                                 -- check # etc.
  note        text,
  allocations jsonb not null default '[]'::jsonb,   -- [{ "item_id": "...", "amount": 123.45 }]
  recorded_by uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists estimate_payments_est_idx on public.estimate_payments(estimate_id);

alter table public.estimate_items    enable row level security;
alter table public.estimate_payments enable row level security;

drop policy if exists estimate_items_boss on public.estimate_items;
create policy estimate_items_boss on public.estimate_items for all to authenticated
  using (public.is_boss()) with check (public.is_boss());

drop policy if exists estimate_payments_boss on public.estimate_payments;
create policy estimate_payments_boss on public.estimate_payments for all to authenticated
  using (public.is_boss()) with check (public.is_boss());

-- Check: should return one row, "line items ready".
select 'line items ready' as status
where exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'estimate_items')
  and exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'estimate_payments');
