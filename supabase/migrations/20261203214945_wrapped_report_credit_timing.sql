alter table public.wrapped_reports
  add column credit_timing jsonb
    check (
      credit_timing is null or (
        jsonb_typeof(credit_timing) = 'object'
        and credit_timing @> '{"version": 1}'
        and coalesce(jsonb_typeof(credit_timing -> 'artists') = 'array', false)
        and coalesce(jsonb_typeof(credit_timing -> 'albums') = 'array', false)
      )
    );

grant update (credit_timing) on public.wrapped_reports to authenticated;

create policy wrapped_add_own_credit_timing on public.wrapped_reports
  for update to authenticated
  using (
    (select auth.uid()) = user_id
    and credit_timing is null
    and (report #> '{recap,hasCreditTiming}') is distinct from 'true'::jsonb
  )
  with check ((select auth.uid()) = user_id and credit_timing is not null);

comment on column public.wrapped_reports.credit_timing is
  'Recovered artist and album listening times for older reports. The owner can fill this once.';
