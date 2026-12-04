-- All fixtures are rolled back.
begin;
select set_config('test.wrapped_a', gen_random_uuid()::text, true);
select set_config('test.wrapped_b', gen_random_uuid()::text, true);
select set_config('test.wrapped_report', gen_random_uuid()::text, true);
select set_config('test.automatic_wrap', overlay(gen_random_uuid()::text placing '8' from 15 for 1), true);
insert into auth.users(id)
values (current_setting('test.wrapped_a')::uuid), (current_setting('test.wrapped_b')::uuid);

create function pg_temp.assert_wrapped(ok boolean, message text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception '%', message; end if; end $$;

select pg_temp.assert_wrapped(not has_table_privilege('anon', 'public.wrapped_reports', 'select'), 'anonymous read access');
select pg_temp.assert_wrapped(not has_table_privilege('authenticated', 'public.wrapped_reports', 'update'), 'authenticated update access');
select pg_temp.assert_wrapped(has_column_privilege('authenticated', 'public.wrapped_reports', 'report', 'update'), 'missing owner report update access');
select pg_temp.assert_wrapped(not has_column_privilege('anon', 'public.wrapped_reports', 'report', 'update'), 'anonymous report update access');
select pg_temp.assert_wrapped(not has_column_privilege('authenticated', 'public.wrapped_reports', 'user_id', 'update'), 'report owner update access');
select pg_temp.assert_wrapped(not has_function_privilege('anon', 'public.delete_custom_wrapped(uuid)', 'execute'), 'anonymous Wrap deletion');
set local role authenticated;
select set_config('request.jwt.claim.sub', current_setting('test.wrapped_a'), true);

insert into public.wrapped_reports (user_id, id, created_at, username, start_day, end_day, listen_count, report)
values ((select auth.uid()), current_setting('test.wrapped_report')::uuid, now(), 'Wrapped fixture A', '2026-01-01', '2026-11-30', 123, '{"version":1,"ranking":["fixture"]}');

insert into public.wrapped_reports (user_id, id, created_at, username, end_day, listen_count, report)
values ((select auth.uid()), current_setting('test.wrapped_report')::uuid, now(), 'Retried fixture A', '2026-11-30', 0, '{"version":1}')
on conflict (user_id, id) do nothing;

select pg_temp.assert_wrapped((select count(*)=1 from public.wrapped_reports), 'duplicate upload created another report');
select pg_temp.assert_wrapped((select listen_count=123 and report->'ranking'='["fixture"]'::jsonb from public.wrapped_reports), 'owner report did not round-trip');

update public.wrapped_reports
set report = report || '{"recap":{"listeningSeconds":450}}'
where id = current_setting('test.wrapped_report')::uuid;

update public.wrapped_reports
set report = report || '{"recap":{"listeningSeconds":480}}'
where id = current_setting('test.wrapped_report')::uuid;

select pg_temp.assert_wrapped((
  select report #> '{recap,listeningSeconds}' = '480'::jsonb
    and report->'ranking' = '["fixture"]'::jsonb
  from public.wrapped_reports where id = current_setting('test.wrapped_report')::uuid
), 'owner report updates did not round-trip');

select set_config('request.jwt.claim.sub', current_setting('test.wrapped_b'), true);
select pg_temp.assert_wrapped((select count(*)=0 from public.wrapped_reports), 'cross-account library read');
with updated as (
  update public.wrapped_reports set report = '{"version":1}'
  where id = current_setting('test.wrapped_report')::uuid returning id
)
select pg_temp.assert_wrapped((select count(*)=0 from updated), 'cross-account report update');
select public.delete_custom_wrapped(current_setting('test.wrapped_report')::uuid);
do $$ begin
  begin
    insert into public.wrapped_reports (user_id, id, created_at, username, end_day, listen_count, report)
    values (current_setting('test.wrapped_a')::uuid, gen_random_uuid(), now(), 'Unauthorized fixture', '2026-11-30', 0, '{}');
    raise exception 'cross-account insert accepted';
  exception when insufficient_privilege then null;
  end;
end $$;

select set_config('request.jwt.claim.sub', current_setting('test.wrapped_a'), true);
select pg_temp.assert_wrapped((select not deleted from public.wrapped_reports where id = current_setting('test.wrapped_report')::uuid), 'another account deleted the report');

insert into public.wrapped_reports (user_id, id, created_at, username, end_day, listen_count, report)
values ((select auth.uid()), current_setting('test.automatic_wrap')::uuid, now(), 'Automatic Wrap', '2026-12-03', 123, '{"version":1}');

do $$ begin
  begin
    perform public.delete_custom_wrapped(current_setting('test.automatic_wrap')::uuid);
    raise exception 'automatic Wrap deletion accepted';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.wrapped_reports set report = '{"deleted":true}' where id = current_setting('test.automatic_wrap')::uuid;
    raise exception 'direct automatic Wrap deletion accepted';
  exception when insufficient_privilege then null;
  end;
end $$;

select public.delete_custom_wrapped(current_setting('test.wrapped_report')::uuid);
select public.delete_custom_wrapped(current_setting('test.wrapped_report')::uuid);
insert into public.wrapped_reports (user_id, id, created_at, username, end_day, listen_count, report)
values ((select auth.uid()), current_setting('test.wrapped_report')::uuid, now(), 'Delayed upload', '2026-12-03', 123, '{"version":1}')
on conflict (user_id, id) do nothing;
update public.wrapped_reports set report = '{"version":1}' where id = current_setting('test.wrapped_report')::uuid;
select pg_temp.assert_wrapped((
  select deleted and report = '{"deleted":true}'::jsonb
  from public.wrapped_reports where id = current_setting('test.wrapped_report')::uuid
), 'deletion retained report data or a stale write restored it');

reset role;
select 'PASS: owner upload, download, update, custom deletion, retry, and account isolation' as result;
rollback;
