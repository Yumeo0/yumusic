create table public.wrapped_reports (
  user_id uuid not null references auth.users(id) on delete cascade,
  id uuid not null,
  created_at timestamptz not null,
  username text not null check (char_length(username) between 1 and 255),
  start_day date,
  end_day date not null check (start_day is null or start_day <= end_day),
  listen_count integer not null check (listen_count >= 0),
  report jsonb not null check (jsonb_typeof(report) = 'object'),
  primary key (user_id, id)
);

alter table public.wrapped_reports enable row level security;
revoke all on public.wrapped_reports from public, anon, authenticated;
grant select, insert on public.wrapped_reports to authenticated;

create policy wrapped_select_own on public.wrapped_reports for select to authenticated
  using ((select auth.uid()) = user_id);
create policy wrapped_insert_own on public.wrapped_reports for insert to authenticated
  with check ((select auth.uid()) = user_id);

comment on table public.wrapped_reports is 'Private immutable Wrapped snapshots with lightweight library summaries.';
