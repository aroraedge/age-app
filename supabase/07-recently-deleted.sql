-- =====================================================================
--  UPDATE 07: Files are never lost by accident
--  - Deleting a file moves it to "Recently deleted" (bosses can restore it).
--  - Only bosses can remove a file for good.
--  Safe to run more than once. (Already run on the live database on Dec 13, 2026.)
-- =====================================================================
alter table public.photos add column if not exists deleted_at timestamptz;
alter table public.photos add column if not exists deleted_by uuid references public.profiles(id) on delete set null;

drop policy if exists photos_delete on public.photos;
create policy photos_delete on public.photos for delete to authenticated
  using (public.is_boss());

drop policy if exists "job photos delete" on storage.objects;
create policy "job photos delete" on storage.objects for delete to authenticated
  using (bucket_id = 'job-photos' and public.is_boss());

select 'photos ready' as status
where exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'photos' and column_name = 'deleted_at');
