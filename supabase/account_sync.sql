begin;

create table if not exists public.flow_account_records_v1 (
  user_id uuid not null references auth.users(id) on delete cascade,
  record_key text not null check (length(record_key) between 1 and 256),
  payload jsonb not null,
  revision bigint not null default 1,
  updated_at timestamptz not null default now(),
  primary key (user_id, record_key)
);

alter table public.flow_account_records_v1 enable row level security;

revoke all on public.flow_account_records_v1 from public, anon, authenticated;
grant select on public.flow_account_records_v1 to authenticated;
grant insert (user_id, record_key, payload), update (payload)
  on public.flow_account_records_v1 to authenticated;

drop policy if exists flow_account_owner_v1 on public.flow_account_records_v1;
create policy flow_account_owner_v1
  on public.flow_account_records_v1 for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create or replace function public.flow_account_bump_revision_v1()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.revision := old.revision + 1;
  new.updated_at := now();
  return new;
end;
$$;

revoke all on function public.flow_account_bump_revision_v1()
  from public, anon, authenticated;

drop trigger if exists flow_account_revision_v1 on public.flow_account_records_v1;
create trigger flow_account_revision_v1
  before update on public.flow_account_records_v1
  for each row execute function public.flow_account_bump_revision_v1();

insert into storage.buckets (id, name, public)
values ('flow-account-files-v1', 'flow-account-files-v1', false)
on conflict (id) do update set public = false;

drop policy if exists flow_account_files_guard_v1 on storage.objects;
create policy flow_account_files_guard_v1
  on storage.objects as restrictive for all to public
  using (
    bucket_id <> 'flow-account-files-v1'
    or (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id <> 'flow-account-files-v1'
    or (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists flow_account_files_read_v1 on storage.objects;
create policy flow_account_files_read_v1
  on storage.objects for select to authenticated
  using (
    bucket_id = 'flow-account-files-v1'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

drop policy if exists flow_account_files_upload_v1 on storage.objects;
create policy flow_account_files_upload_v1
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'flow-account-files-v1'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

commit;

select current_database() as database,
       to_regclass('public.flow_account_records_v1') as account_table,
       not public as private_files
from storage.buckets
where id = 'flow-account-files-v1';
