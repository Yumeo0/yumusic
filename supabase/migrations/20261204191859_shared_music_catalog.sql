-- Versioned metadata and credits extend the Wrapped catalog in place.
alter table public.music_catalog_songs
  add column metadata_version integer check (metadata_version > 0),
  add column upload boolean,
  add column recording_checked_at timestamptz,
  add column recording_status text check (recording_status in ('matched', 'no_match', 'ambiguous')),
  add column recording_source text check (recording_source in ('youtube_url', 'metadata')),
  add constraint music_catalog_song_recording_result check (recording_status is null or (
    recording_checked_at is not null and (recording_status = 'matched') = (recording_mbid is not null)
  )),
  add constraint music_catalog_song_recording_source check (recording_source is null or recording_status is not null),
  add column verified_at timestamptz;

-- A credit can retain its artist and display name after a channel is withdrawn.
alter table public.music_catalog_artists drop constraint music_catalog_artists_check;

create table public.music_catalog_artist_channels (
  youtube_id text primary key check (youtube_id ~ '^UC[A-Za-z0-9_-]{22}$'),
  artist_id uuid references public.music_catalog_artists(id) on delete set null,
  name text not null check (char_length(btrim(name)) between 1 and 512),
  checked_at timestamptz,
  verified_at timestamptz
);
create index music_catalog_artist_channels_artist_id_idx
  on public.music_catalog_artist_channels (artist_id) where artist_id is not null;

create table public.music_catalog_song_credits (
  youtube_id text not null references public.music_catalog_songs(youtube_id) on delete cascade,
  position integer not null check (position between 0 and 31),
  credited_name text not null check (char_length(btrim(credited_name)) between 1 and 512),
  artist_id uuid references public.music_catalog_artists(id) on delete set null,
  channel_id text check (channel_id ~ '^UC[A-Za-z0-9_-]{22}$'),
  primary key (youtube_id, position)
);
create index music_catalog_song_credits_artist_id_idx
  on public.music_catalog_song_credits (artist_id) where artist_id is not null;
create index music_catalog_song_credits_channel_id_idx
  on public.music_catalog_song_credits (channel_id) where channel_id is not null;

insert into public.music_catalog_artist_channels (youtube_id, artist_id, name)
  select youtube_id, id, name from public.music_catalog_artists where youtube_id is not null;

insert into public.music_catalog_song_credits (youtube_id, position, credited_name, artist_id, channel_id)
  select s.youtube_id, 0, coalesce(a.name, s.artist_credit), a.id, a.youtube_id
  from public.music_catalog_songs s
  left join public.music_catalog_artists a on a.id = s.artist_id
  where a.id is not null or btrim(s.artist_credit) <> '';

alter table public.music_catalog_artist_channels enable row level security;
alter table public.music_catalog_song_credits enable row level security;
revoke all on public.music_catalog_artist_channels, public.music_catalog_song_credits
  from public, anon, authenticated;
grant select on public.music_catalog_artist_channels, public.music_catalog_song_credits
  to anon, authenticated;
create policy music_catalog_artist_channels_read on public.music_catalog_artist_channels
  for select to anon, authenticated using (true);
create policy music_catalog_song_credits_read on public.music_catalog_song_credits
  for select to anon, authenticated using (true);

revoke insert on public.music_catalog_artists, public.music_catalog_songs, public.music_catalog_highlights
  from authenticated;
revoke update (youtube_id, musicbrainz_id) on public.music_catalog_artists from authenticated;
revoke update (recording_mbid, artist_id) on public.music_catalog_songs from authenticated;
drop policy music_catalog_artists_insert on public.music_catalog_artists;
drop policy music_catalog_songs_insert on public.music_catalog_songs;
drop policy music_catalog_highlights_insert on public.music_catalog_highlights;
drop policy music_catalog_artists_enrich on public.music_catalog_artists;
drop policy music_catalog_songs_enrich on public.music_catalog_songs;
drop trigger preserve_music_catalog_artist_ids on public.music_catalog_artists;
drop trigger preserve_music_catalog_song_ids on public.music_catalog_songs;
drop function public.preserve_music_catalog_ids();

grant select, insert, update, delete on public.music_catalog_artists, public.music_catalog_songs,
  public.music_catalog_highlights, public.music_catalog_artist_channels, public.music_catalog_song_credits
  to service_role;

create schema music_catalog_private;
revoke all on schema music_catalog_private from public, anon, authenticated;
grant usage on schema music_catalog_private to service_role;

create table music_catalog_private.jobs (
  kind text not null,
  target text not null,
  lease_token uuid not null,
  expires_at timestamptz not null,
  primary key (kind, target),
  check ((kind = 'video' and target ~ '^[A-Za-z0-9_-]{11}$')
    or (kind = 'artist' and target ~ '^UC[A-Za-z0-9_-]{22}$'))
);
create index music_catalog_jobs_expires_at_idx on music_catalog_private.jobs (expires_at);

create table music_catalog_private.provider_limits (
  provider text primary key,
  window_start timestamptz not null,
  requests integer not null check (requests >= 0)
);
insert into music_catalog_private.provider_limits (provider, window_start, requests)
  values ('musicbrainz', '-infinity', 0), ('youtube', '-infinity', 0);

create table music_catalog_private.submission_limits (
  user_id uuid primary key references auth.users(id) on delete cascade,
  window_start timestamptz not null,
  requests integer not null check (requests >= 0)
);

create table music_catalog_private.highlight_candidates (
  like public.music_catalog_highlights including constraints,
  submitted_at timestamptz not null default now(),
  foreign key (youtube_id) references public.music_catalog_songs(youtube_id) on delete cascade,
  primary key (youtube_id, analyzer, start_ms, end_ms, duration_ms, label)
);

create table music_catalog_private.recording_candidates (
  youtube_id text not null references public.music_catalog_songs(youtube_id) on delete cascade,
  recording_mbid uuid not null,
  primary key (youtube_id, recording_mbid)
);

alter table music_catalog_private.jobs enable row level security;
alter table music_catalog_private.provider_limits enable row level security;
alter table music_catalog_private.submission_limits enable row level security;
alter table music_catalog_private.highlight_candidates enable row level security;
alter table music_catalog_private.recording_candidates enable row level security;
revoke all on all tables in schema music_catalog_private from public, anon, authenticated;
grant select, insert, update, delete on all tables in schema music_catalog_private to service_role;

create function public.claim_music_catalog_job(p_kind text, p_key text) returns uuid
language sql security invoker set search_path = ''
as $$
  insert into music_catalog_private.jobs as jobs (kind, target, lease_token, expires_at)
  values (p_kind, p_key, gen_random_uuid(), clock_timestamp() + interval '45 seconds')
  on conflict (kind, target) do update
  set lease_token = excluded.lease_token, expires_at = excluded.expires_at
  where jobs.expires_at <= clock_timestamp()
  returning lease_token;
$$;

create function public.release_music_catalog_job(p_kind text, p_key text, p_token uuid) returns void
language sql security invoker set search_path = ''
as $$
  delete from music_catalog_private.jobs
  where kind = p_kind and target = p_key and lease_token = p_token;
$$;

create function public.reserve_music_catalog_provider_slot() returns boolean
language plpgsql security invoker set search_path = ''
as $$
declare
  reserved_at timestamptz := clock_timestamp();
begin
  update music_catalog_private.provider_limits
  set window_start = reserved_at
  where provider = 'musicbrainz' and window_start <= reserved_at - interval '1 second';
  return found;
end;
$$;

create function public.allow_music_catalog_submission(p_user_id uuid) returns boolean
language plpgsql security invoker set search_path = ''
as $$
declare
  requested_at timestamptz := clock_timestamp();
  hourly_window timestamptz := date_trunc('hour', requested_at, 'UTC');
  daily_window timestamptz := date_trunc('day', requested_at, 'UTC');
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
  where limits.window_start <> hourly_window or limits.requests < 40;
  if not found then
    return false;
  end if;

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

create function public.publish_music_catalog_artist(
  p_youtube_id text, p_name text, p_musicbrainz_id uuid
) returns void
language plpgsql security invoker set search_path = ''
as $$
declare
  resolved_artist_id uuid;
begin
  if p_musicbrainz_id is not null then
    insert into public.music_catalog_artists (musicbrainz_id, name)
    values (p_musicbrainz_id, p_name)
    on conflict (musicbrainz_id) do nothing;
    select id into strict resolved_artist_id from public.music_catalog_artists
    where musicbrainz_id = p_musicbrainz_id;
  end if;

  insert into public.music_catalog_artist_channels as channels
    (youtube_id, artist_id, name, checked_at, verified_at)
  values (p_youtube_id, resolved_artist_id, p_name, now(), now())
  on conflict (youtube_id) do update
  set artist_id = coalesce(excluded.artist_id, case when channels.checked_at is not null then channels.artist_id end),
      name = excluded.name,
      checked_at = excluded.checked_at,
      verified_at = excluded.verified_at;
end;
$$;

create function public.withdraw_music_catalog_artist(p_youtube_id text) returns void
language sql security invoker set search_path = ''
as $$
  update public.music_catalog_artists set youtube_id = null where youtube_id = p_youtube_id;
  delete from public.music_catalog_artist_channels where youtube_id = p_youtube_id;
  update public.music_catalog_song_credits set channel_id = null where channel_id = p_youtube_id;
$$;

create function public.withdraw_music_catalog_video(p_youtube_id text) returns void
language sql security invoker set search_path = ''
as $$
  select pg_advisory_xact_lock(hashtextextended('music_catalog_video:' || p_youtube_id, 0));
  delete from public.music_catalog_songs where youtube_id = p_youtube_id;
$$;

create function public.publish_music_catalog_video(
  p_youtube_id text, p_metadata jsonb, p_highlight jsonb, p_trusted boolean
) returns void
language plpgsql security invoker set search_path = ''
as $$
declare
  credits jsonb;
  credit record;
  candidates jsonb;
  lookup_completed boolean;
  incoming_recording_mbid uuid;
  incoming_recording_status text;
  published_recording_status text;
  prior_version integer;
  timing public.music_catalog_highlights%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('music_catalog_video:' || p_youtube_id, 0));
  if p_metadata is not null then
    credits := p_metadata->'credits';
    if jsonb_typeof(p_metadata) is distinct from 'object'
      or jsonb_typeof(p_metadata->'title') is distinct from 'string'
      or jsonb_typeof(p_metadata->'metadataVersion') is distinct from 'number'
      or jsonb_typeof(p_metadata->'recordingChecked') is distinct from 'boolean'
      or coalesce(jsonb_typeof(p_metadata->'upload'), 'null') not in ('boolean', 'null')
      or jsonb_typeof(credits) is distinct from 'array' then
      raise exception 'Invalid catalog metadata' using errcode = '22023';
    end if;
    if jsonb_array_length(credits) > 32 then
      raise exception 'Too many song credits' using errcode = '22023';
    end if;
    candidates := nullif(p_metadata->'recordingCandidates', 'null'::jsonb);
    if candidates is not null then
      if jsonb_typeof(candidates) <> 'array' or jsonb_array_length(candidates) > 20 then
        raise exception 'Invalid recording candidates' using errcode = '22023';
      end if;
    end if;
    lookup_completed := (p_metadata->>'recordingChecked')::boolean;
    incoming_recording_mbid := (p_metadata->>'recordingMbid')::uuid;
    if lookup_completed then
      incoming_recording_status := coalesce(p_metadata->>'recordingStatus',
        case when incoming_recording_mbid is not null then 'matched' else 'no_match' end);
    end if;

    select metadata_version into prior_version from public.music_catalog_songs where youtube_id = p_youtube_id;

    insert into public.music_catalog_songs as songs
      (youtube_id, title, artist_credit, upload, metadata_version, recording_mbid,
        recording_checked_at, recording_status, recording_source, verified_at)
    values (
      p_youtube_id, btrim(p_metadata->>'title'), '', (p_metadata->>'upload')::boolean,
      (p_metadata->>'metadataVersion')::integer, incoming_recording_mbid,
      case when lookup_completed then now() end, incoming_recording_status, p_metadata->>'recordingSource', now()
    )
    on conflict (youtube_id) do update
    set title = excluded.title,
        upload = coalesce(excluded.upload, songs.upload),
        metadata_version = excluded.metadata_version,
        recording_mbid = case
          when excluded.recording_mbid is not null then excluded.recording_mbid
          when excluded.recording_checked_at is not null and songs.recording_checked_at is null then null
          else songs.recording_mbid
        end,
        recording_checked_at = coalesce(excluded.recording_checked_at, songs.recording_checked_at),
        recording_status = case
          when excluded.recording_mbid is not null then coalesce(excluded.recording_status,
            case when excluded.recording_mbid = songs.recording_mbid then songs.recording_status end)
          when excluded.recording_checked_at is null or songs.recording_status = 'matched' then songs.recording_status
          else excluded.recording_status
        end,
        recording_source = case
          when excluded.recording_mbid is not null then coalesce(excluded.recording_source,
            case when excluded.recording_mbid = songs.recording_mbid then songs.recording_source end)
          when excluded.recording_checked_at is null or songs.recording_status = 'matched' then songs.recording_source
          else excluded.recording_source
        end,
        verified_at = excluded.verified_at
    where coalesce(songs.metadata_version, 0) <= excluded.metadata_version
    returning songs.recording_status into published_recording_status;

    if found then
      if lookup_completed then
        delete from music_catalog_private.recording_candidates where youtube_id = p_youtube_id;
        if published_recording_status = 'ambiguous' then
          insert into music_catalog_private.recording_candidates (youtube_id, recording_mbid)
            select p_youtube_id, candidate::uuid from jsonb_array_elements_text(candidates) as candidate
            on conflict do nothing;
        end if;
      end if;

      -- Acquire new artist identities and channel mappings in the same order across songs.
      insert into public.music_catalog_artists (musicbrainz_id, name)
        select entry."artistMbid", min(btrim(entry.name))
        from jsonb_to_recordset(credits) as entry(name text, "artistMbid" uuid)
        where entry."artistMbid" is not null group by entry."artistMbid" order by entry."artistMbid"
        on conflict (musicbrainz_id) do nothing;

      for credit in
        select distinct on (entry->>'channelId')
          entry->>'channelId' as channel_id, btrim(entry->>'name') as credited_name,
          (entry->>'artistMbid')::uuid as artist_mbid
        from jsonb_array_elements(credits) with ordinality as parsed(entry, ordinal)
        where entry->'channelVerified' = 'true'::jsonb
          and entry->>'channelId' is not null and entry->>'artistMbid' is not null
        order by entry->>'channelId', ordinal
      loop
        perform public.publish_music_catalog_artist(credit.channel_id, credit.credited_name, credit.artist_mbid);
      end loop;

      insert into public.music_catalog_song_credits as current_credit
        (youtube_id, position, credited_name, artist_id, channel_id)
        select p_youtube_id, (ordinal - 1)::integer, btrim(entry->>'name'),
          coalesce(artist.id, channels.artist_id), entry->>'channelId'
        from jsonb_array_elements(credits) with ordinality as parsed(entry, ordinal)
        left join public.music_catalog_artists artist on artist.musicbrainz_id = (entry->>'artistMbid')::uuid
        left join public.music_catalog_artist_channels channels
          on channels.youtube_id = entry->>'channelId'
          and channels.checked_at is not null and channels.verified_at is not null
          and lower(normalize(btrim(channels.name))) = lower(normalize(btrim(entry->>'name')))
        on conflict (youtube_id, position) do update
        set credited_name = excluded.credited_name,
            artist_id = coalesce(excluded.artist_id, case
              when prior_version is not null and current_credit.credited_name = excluded.credited_name
              then current_credit.artist_id end),
            channel_id = coalesce(excluded.channel_id, case
              when prior_version is not null and current_credit.credited_name = excluded.credited_name
              then current_credit.channel_id end);

      delete from public.music_catalog_song_credits
      where youtube_id = p_youtube_id and position >= jsonb_array_length(credits);

      update public.music_catalog_songs
      set artist_credit = coalesce((select left(string_agg(credited_name, ', ' order by position), 512)
        from public.music_catalog_song_credits where youtube_id = p_youtube_id), ''),
          artist_id = (select artist_id from public.music_catalog_song_credits
            where youtube_id = p_youtube_id and position = 0)
      where youtube_id = p_youtube_id;
    end if;
  elsif p_highlight is not null then
    perform 1 from public.music_catalog_songs
    where youtube_id = p_youtube_id and verified_at is not null;
    if not found then
      raise exception 'Catalog video has not been verified' using errcode = '22023';
    end if;
  end if;

  if p_highlight is not null then
    select p_highlight->>'analyzer', (p_highlight->>'durationMs')::integer,
      (p_highlight->>'startMs')::integer, (p_highlight->>'endMs')::integer,
      p_highlight->>'label'
    into timing.analyzer, timing.duration_ms, timing.start_ms, timing.end_ms, timing.label;
    if p_trusted then
      insert into public.music_catalog_highlights (youtube_id, analyzer, duration_ms, start_ms, end_ms, label)
      values (p_youtube_id, timing.analyzer, timing.duration_ms, timing.start_ms, timing.end_ms, timing.label)
      on conflict (youtube_id, analyzer) do update
      set duration_ms = excluded.duration_ms, start_ms = excluded.start_ms,
          end_ms = excluded.end_ms, label = excluded.label;

      delete from music_catalog_private.highlight_candidates
      where youtube_id = p_youtube_id and analyzer = timing.analyzer;
    elsif not exists (
      select 1 from public.music_catalog_highlights
      where youtube_id = p_youtube_id and analyzer = timing.analyzer
        and abs(duration_ms - timing.duration_ms) <= 3000
    ) then
      insert into music_catalog_private.highlight_candidates
        (youtube_id, analyzer, duration_ms, start_ms, end_ms, label)
      values (p_youtube_id, timing.analyzer, timing.duration_ms, timing.start_ms, timing.end_ms, timing.label)
      on conflict do nothing;
    end if;
  end if;
end;
$$;

revoke all on function
  public.claim_music_catalog_job(text, text),
  public.release_music_catalog_job(text, text, uuid),
  public.reserve_music_catalog_provider_slot(),
  public.allow_music_catalog_submission(uuid),
  public.publish_music_catalog_artist(text, text, uuid),
  public.publish_music_catalog_video(text, jsonb, jsonb, boolean),
  public.withdraw_music_catalog_artist(text),
  public.withdraw_music_catalog_video(text)
  from public, anon, authenticated;

grant execute on function
  public.claim_music_catalog_job(text, text),
  public.release_music_catalog_job(text, text, uuid),
  public.reserve_music_catalog_provider_slot(),
  public.allow_music_catalog_submission(uuid),
  public.publish_music_catalog_artist(text, text, uuid),
  public.publish_music_catalog_video(text, jsonb, jsonb, boolean),
  public.withdraw_music_catalog_artist(text),
  public.withdraw_music_catalog_video(text)
  to service_role;
