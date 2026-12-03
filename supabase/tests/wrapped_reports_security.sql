-- All fixtures are rolled back.
begin;
select set_config('test.wrapped_a', gen_random_uuid()::text, true);
select set_config('test.wrapped_b', gen_random_uuid()::text, true);
select set_config('test.wrapped_report', gen_random_uuid()::text, true);
insert into auth.users(id)
values (current_setting('test.wrapped_a')::uuid), (current_setting('test.wrapped_b')::uuid);

create function pg_temp.assert_wrapped(ok boolean, message text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception '%', message; end if; end $$;

select pg_temp.assert_wrapped(not has_table_privilege('anon', 'public.wrapped_reports', 'select'), 'anonymous read access');
select pg_temp.assert_wrapped(not has_table_privilege('authenticated', 'public.wrapped_reports', 'update'), 'authenticated update access');
set local role authenticated;
select set_config('request.jwt.claim.sub', current_setting('test.wrapped_a'), true);

insert into public.wrapped_reports (user_id, id, created_at, username, start_day, end_day, listen_count, report)
values ((select auth.uid()), current_setting('test.wrapped_report')::uuid, now(), 'Wrapped fixture A', '2026-01-01', '2026-11-30', 123, '{"version":1,"ranking":["fixture"]}');

insert into public.wrapped_reports (user_id, id, created_at, username, end_day, listen_count, report)
values ((select auth.uid()), current_setting('test.wrapped_report')::uuid, now(), 'Retried fixture A', '2026-11-30', 0, '{"version":1}')
on conflict (user_id, id) do nothing;

select pg_temp.assert_wrapped((select count(*)=1 from public.wrapped_reports), 'duplicate upload created another report');
select pg_temp.assert_wrapped((select listen_count=123 and report->'ranking'='["fixture"]'::jsonb from public.wrapped_reports), 'owner report did not round-trip');

select set_config('request.jwt.claim.sub', current_setting('test.wrapped_b'), true);
select pg_temp.assert_wrapped((select count(*)=0 from public.wrapped_reports), 'cross-account library read');
do $$ begin
  begin
    insert into public.wrapped_reports (user_id, id, created_at, username, end_day, listen_count, report)
    values (current_setting('test.wrapped_a')::uuid, gen_random_uuid(), now(), 'Unauthorized fixture', '2026-11-30', 0, '{}');
    raise exception 'cross-account insert accepted';
  exception when insufficient_privilege then null;
  end;
end $$;

reset role;
select 'PASS: owner upload and download, retry, and account isolation' as result;
rollback;
