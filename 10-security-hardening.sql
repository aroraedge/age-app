-- =====================================================================
--  UPDATE 10: Security hardening
--  Run after updates 07, 08 and 09. Safe to run more than once.
--
--  1. Tasks: employees can only change a task's status (start date now protected too).
--  2. Time on site: employees can't move time to another person or job, and any time an
--     employee types in by hand (instead of "I'm here" / "I'm leaving") is flagged for bosses.
--  3. Files and notes: employees can't re-assign who added them or which job they're on.
--  4. Profiles: a profile photo can only point at this app's own photo storage.
--  5. Size limits on text people type (stops junk floods), and photo size/type limits.
-- =====================================================================

-- 1. Tasks ------------------------------------------------------------
create or replace function public.guard_task() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_boss() then
    new.title       := old.title;
    new.description := old.description;
    new.priority    := old.priority;
    new.due_date    := old.due_date;
    new.start_date  := old.start_date;
    new.sort_order  := old.sort_order;
    new.job_id      := old.job_id;
    new.created_by  := old.created_by;
  end if;
  if new.status = 'done' and old.status <> 'done' then
    new.completed_at := now();
  elsif new.status <> 'done' then
    new.completed_at := null;
  end if;
  return new;
end;
$$;

-- 2. Time on site -----------------------------------------------------
alter table public.time_logs add column if not exists edited_at timestamptz;
alter table public.time_logs add column if not exists edited_by uuid references public.profiles(id) on delete set null;

create or replace function public.guard_time_log() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  boss boolean := auth.uid() is null or public.is_boss();
  slack interval := interval '15 minutes';
begin
  if tg_op = 'INSERT' then
    new.edited_at := null; new.edited_by := null;
    if not boss then
      -- Typed-in or synced-late arrivals are allowed but flagged.
      if abs(extract(epoch from (now() - new.arrived_at))) > extract(epoch from slack)
         or (new.departed_at is not null and abs(extract(epoch from (now() - new.departed_at))) > extract(epoch from slack)) then
        new.edited_at := now(); new.edited_by := auth.uid();
      end if;
    end if;
  else
    if not boss then
      new.user_id   := old.user_id;            -- can't hand your hours to someone else
      new.job_id    := old.job_id;             -- or move them to another job
      new.edited_at := old.edited_at; new.edited_by := old.edited_by;
      if new.arrived_at is distinct from old.arrived_at
         or (new.departed_at is distinct from old.departed_at
             and (old.departed_at is not null or abs(extract(epoch from (now() - new.departed_at))) > extract(epoch from slack))) then
        new.edited_at := now(); new.edited_by := auth.uid();
      end if;
    end if;
  end if;
  if new.departed_at is not null and new.departed_at < new.arrived_at then
    raise exception 'Leave time must be after arrive time';
  end if;
  if new.arrived_at > now() + slack then
    raise exception 'Arrive time can''t be in the future';
  end if;
  return new;
end;
$$;
drop trigger if exists guard_time_log on public.time_logs;
create trigger guard_time_log before insert or update on public.time_logs
  for each row execute function public.guard_time_log();

-- 3. Files and notes --------------------------------------------------
create or replace function public.guard_photo() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_boss() then
    new.user_id   := old.user_id;
    new.job_id    := old.job_id;
    new.path      := old.path;
    new.mime      := old.mime;
    new.size      := old.size;
    new.file_name := old.file_name;
  end if;
  return new;
end;
$$;
drop trigger if exists guard_photo on public.photos;
create trigger guard_photo before update on public.photos
  for each row execute function public.guard_photo();

-- Files must be stored in the uploader's own folder of the app's private bucket.
drop policy if exists photos_insert on public.photos;
create policy photos_insert on public.photos for insert to authenticated
  with check (public.is_active() and user_id = auth.uid()
              and (folder = 'photos' or public.is_boss())
              and split_part(path, '/', 1) = auth.uid()::text);

create or replace function public.guard_note() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_boss() then
    new.user_id := old.user_id;
    new.job_id  := old.job_id;
  end if;
  return new;
end;
$$;
drop trigger if exists guard_note on public.notes;
create trigger guard_note before update on public.notes
  for each row execute function public.guard_note();

-- 4. Profiles ---------------------------------------------------------
create or replace function public.guard_profile() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and not public.is_boss() then
    new.role   := old.role;
    new.status := old.status;
    new.email  := old.email;
  end if;
  -- Profile photos may only come from this app's photo storage, in that person's own folder.
  if new.avatar_url is not null
     and new.avatar_url not like '%/storage/v1/object/public/avatars/' || new.id::text || '/%' then
    new.avatar_url := old.avatar_url;
  end if;
  new.full_name := left(coalesce(new.full_name, ''), 80);
  new.phone     := left(new.phone, 30);
  return new;
end;
$$;

-- 5. Size limits (existing rows are left alone) -------------------------
do $$ begin
  alter table public.notes    add constraint notes_body_len    check (char_length(body)  <= 5000) not valid;
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.tasks    add constraint tasks_title_len   check (char_length(title) <= 200)  not valid;
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.jobs     add constraint jobs_title_len    check (char_length(title) <= 200)  not valid;
exception when duplicate_object then null; end $$;

-- Profile photos: images only, up to 5 MB.
update storage.buckets set file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg','image/png','image/webp']
where id = 'avatars';

-- Check: should return one row, "security ready".
select 'security ready' as status
where exists (select 1 from pg_trigger where tgname = 'guard_time_log')
  and exists (select 1 from pg_trigger where tgname = 'guard_photo')
  and exists (select 1 from information_schema.columns where table_name = 'time_logs' and column_name = 'edited_at');
