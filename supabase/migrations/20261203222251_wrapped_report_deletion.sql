alter table public.wrapped_reports
  add column deleted boolean generated always as (report = '{"deleted":true}'::jsonb) stored not null;

alter policy wrapped_insert_own on public.wrapped_reports
  with check ((select auth.uid()) = user_id and (not deleted or substring(id::text, 15, 1) = '4'));

alter policy wrapped_update_own on public.wrapped_reports
  using ((select auth.uid()) = user_id and not deleted)
  with check ((select auth.uid()) = user_id and (not deleted or substring(id::text, 15, 1) = '4'));

create function public.delete_custom_wrapped(wrapped_id uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  owner uuid := (select auth.uid());
begin
  if owner is null or wrapped_id is null or substring(wrapped_id::text, 15, 1) <> '4' then
    raise exception 'Only your custom Wraps can be deleted' using errcode = '42501';
  end if;

  -- Claim the ID even if the original report is still waiting to upload.
  insert into public.wrapped_reports (user_id, id, created_at, username, end_day, listen_count, report)
  values (owner, wrapped_id, now(), 'Deleted Wrap', current_date, 0, '{"deleted":true}')
  on conflict (user_id, id) do nothing;

  update public.wrapped_reports
  set report = '{"deleted":true}'
  where user_id = owner and id = wrapped_id and not deleted;
end;
$$;

revoke all on function public.delete_custom_wrapped(uuid) from public, anon, authenticated;
grant execute on function public.delete_custom_wrapped(uuid) to authenticated;
