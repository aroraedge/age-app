-- =====================================================================
--  UPDATE 11: ETI tab. Estimate line items become tasks on the job.
--  - tasks.estimate_item_id remembers which line item a task came from,
--    so the same line item can't be made into a task twice.
--  - Only bosses can set or change it (employees can still only change status).
--  Safe to run more than once.
-- =====================================================================
alter table public.tasks add column if not exists estimate_item_id uuid
  references public.estimate_items(id) on delete set null;
create unique index if not exists tasks_estimate_item_uniq
  on public.tasks(estimate_item_id) where estimate_item_id is not null;

create or replace function public.guard_task() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_boss() then
    new.title            := old.title;
    new.description      := old.description;
    new.priority         := old.priority;
    new.due_date         := old.due_date;
    new.start_date       := old.start_date;
    new.sort_order       := old.sort_order;
    new.job_id           := old.job_id;
    new.created_by       := old.created_by;
    new.estimate_item_id := old.estimate_item_id;
  end if;
  if new.status = 'done' and old.status <> 'done' then
    new.completed_at := now();
  elsif new.status <> 'done' then
    new.completed_at := null;
  end if;
  return new;
end;
$$;

-- Check: should return one row, "eti ready".
select 'eti ready' as status
where exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'tasks' and column_name = 'estimate_item_id');
