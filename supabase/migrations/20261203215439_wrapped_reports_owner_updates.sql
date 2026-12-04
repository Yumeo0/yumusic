do $$
begin
  lock table public.wrapped_reports in access exclusive mode;
  if exists (select 1 from public.wrapped_reports where credit_timing is not null) then
    raise exception 'Move existing recovered listening times into their reports before removing credit_timing.';
  end if;
  drop policy wrapped_add_own_credit_timing on public.wrapped_reports;
  alter table public.wrapped_reports drop column credit_timing;
end
$$;

grant update (report) on public.wrapped_reports to authenticated;
create policy wrapped_update_own on public.wrapped_reports
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

comment on table public.wrapped_reports is 'Private Wrapped reports with lightweight library summaries.';
