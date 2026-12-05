-- Leave room for finishing verified songs after discovery uses its hourly quota.
create function public.allow_music_catalog_submission(p_user_id uuid, p_followup boolean) returns boolean
language plpgsql security invoker set search_path = '' as $$
declare
  requested_at timestamptz := clock_timestamp();
  hourly_window timestamptz := date_trunc('hour', requested_at, 'UTC');
  daily_window timestamptz := date_trunc('day', requested_at, 'UTC');
  account_limit integer := case when p_followup then 60 else 40 end;
  budget music_catalog_private.provider_limits%rowtype;
begin
  select * into strict budget from music_catalog_private.provider_limits
  where provider = 'youtube' for update;
  if budget.window_start = daily_window and budget.requests >= 1000 then
    return false;
  end if;

  insert into music_catalog_private.submission_limits as limits (user_id, window_start, requests)
  values (p_user_id, hourly_window, 1)
  on conflict (user_id) do update
  set window_start = excluded.window_start,
      requests = case when limits.window_start = hourly_window then limits.requests + 1 else 1 end
  where limits.window_start <> hourly_window or limits.requests < account_limit;
  if not found then return false; end if;

  update music_catalog_private.provider_limits
  set window_start = daily_window,
      requests = case when budget.window_start = daily_window then budget.requests + 1 else 1 end
  where provider = 'youtube';

  if budget.window_start <> daily_window then
    delete from music_catalog_private.jobs where expires_at < daily_window;
    delete from music_catalog_private.submission_limits where window_start < daily_window;
  end if;
  return true;
end;
$$;

revoke all on function public.allow_music_catalog_submission(uuid, boolean) from public, anon, authenticated;
grant execute on function public.allow_music_catalog_submission(uuid, boolean) to service_role;

create or replace function public.allow_music_catalog_submission(p_user_id uuid) returns boolean
language sql security invoker set search_path = '' as $$
  select public.allow_music_catalog_submission(p_user_id, false);
$$;
