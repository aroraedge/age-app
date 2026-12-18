-- =====================================================================
--  UPDATE 08: Start dates on tasks (for the Gantt chart in Tasks → Gantt)
--  Safe to run more than once.
-- =====================================================================
alter table public.tasks add column if not exists start_date date;

-- Check: should return one row, "tasks ready".
select 'tasks ready' as status
where exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'tasks' and column_name = 'start_date');
