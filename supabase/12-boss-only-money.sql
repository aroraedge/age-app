-- =====================================================================
--  UPDATE 12: Crew never see money.
--  - Estimate PDFs/photos (stored under ".../estimates/...") go in a
--    boss-only "Estimates" folder on the job. Crew can't list them, and
--    file storage refuses them to crew even with a direct link.
--  - Approving an estimate puts its file in that folder (not ICR).
--  - Dollar amounts are removed from tasks that came from line items.
--  Safe to run more than once.
-- =====================================================================

-- 1. Allow the new folder
alter table public.photos drop constraint if exists photos_folder_check;
alter table public.photos add constraint photos_folder_check
  check (folder in ('icr','design','photos','estimates'));

-- 2. Existing estimate files move to the Estimates folder
update public.photos set folder = 'estimates'
where path like '%/estimates/%' and folder <> 'estimates';

-- 3. New estimate files always land there (approve / new version / uploads)
create or replace function public.estimate_file_folder() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.path like '%/estimates/%' then new.folder := 'estimates'; end if;
  return new;
end;
$$;
drop trigger if exists estimate_file_folder on public.photos;
create trigger estimate_file_folder before insert or update of path, folder on public.photos
  for each row execute function public.estimate_file_folder();

-- 4. Crew can't see estimate file rows...
drop policy if exists photos_read on public.photos;
create policy photos_read on public.photos for select to authenticated
  using (public.is_active() and (public.is_boss() or (folder <> 'estimates' and path not like '%/estimates/%')));

-- 5. ...or open the files themselves
drop policy if exists "job photos read" on storage.objects;
create policy "job photos read" on storage.objects for select to authenticated
  using (bucket_id = 'job-photos' and public.is_active()
         and (public.is_boss() or name not like '%/estimates/%'));

-- 6. Remove dollar amounts from tasks made from line items
update public.tasks
set description = nullif(btrim(regexp_replace(regexp_replace(description, '\$\s?[0-9][0-9,]*(\.[0-9]{1,2})?', '', 'g'), '[ \t]{2,}', ' ', 'g')), '')
where estimate_item_id is not null and description ~ '\$\s?[0-9]';

-- Check: should return one row, "money hidden".
select 'money hidden' as status
where exists (select 1 from pg_trigger where tgname = 'estimate_file_folder');
