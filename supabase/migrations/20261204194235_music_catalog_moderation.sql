alter table public.music_catalog_songs add column edited_at timestamptz;
alter table public.music_catalog_songs drop constraint music_catalog_songs_recording_source_check;
alter table public.music_catalog_songs add constraint music_catalog_songs_recording_source_check
  check (recording_source in ('youtube_url', 'metadata', 'manual'));

create table music_catalog_private.trusted_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  trusted_by uuid references auth.users(id) on delete set null,
  trusted_at timestamptz not null default now()
);
create index music_catalog_trusted_by_idx on music_catalog_private.trusted_users (trusted_by);

create table music_catalog_private.corrections (
  id uuid primary key default gen_random_uuid(),
  youtube_id text not null check (youtube_id ~ '^[A-Za-z0-9_-]{11}$'),
  submitted_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  base_edited_at timestamptz,
  before_data jsonb not null,
  proposed_data jsonb not null,
  state text not null default 'pending' check (state in ('pending', 'published', 'rejected')),
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz
);
create index music_catalog_corrections_review_idx on music_catalog_private.corrections (state, created_at desc, id);
create index music_catalog_corrections_submitter_idx on music_catalog_private.corrections (submitted_by, created_at desc);
create index music_catalog_corrections_reviewer_idx on music_catalog_private.corrections (reviewed_by);
create index music_catalog_corrections_video_idx on music_catalog_private.corrections (youtube_id);

alter table music_catalog_private.trusted_users enable row level security;
alter table music_catalog_private.corrections enable row level security;
revoke all on music_catalog_private.trusted_users, music_catalog_private.corrections from public, anon, authenticated;
grant select, insert, update, delete on music_catalog_private.trusted_users, music_catalog_private.corrections to service_role;

-- Keep the existing RPC for automatic enrichment, while allowing audio updates on manually edited videos.
alter function public.publish_music_catalog_video(text, jsonb, jsonb, boolean)
  rename to publish_music_catalog_video_unchecked;
create function public.publish_music_catalog_video(
  p_youtube_id text, p_metadata jsonb, p_highlight jsonb, p_trusted boolean
) returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('music_catalog_video:' || p_youtube_id, 0));
  if exists (select from public.music_catalog_songs where youtube_id = p_youtube_id and edited_at is not null) then
    p_metadata := null;
  end if;
  perform public.publish_music_catalog_video_unchecked(p_youtube_id, p_metadata, p_highlight, p_trusted);
end;
$$;

create function public.catalog_is_trusted_user(p_user_id uuid) returns boolean
language sql stable security invoker set search_path = '' as $$
  select exists (select from music_catalog_private.trusted_users where user_id = p_user_id);
$$;

create function music_catalog_private.confirmed_users() returns table (id uuid, email text)
language sql stable security definer set search_path = '' as $$
  select u.id, u.email::text from auth.users u where u.email_confirmed_at is not null;
$$;

create function music_catalog_private.song_snapshot(p_youtube_id text) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'title', s.title, 'recordingMbid', s.recording_mbid, 'editedAt', s.edited_at,
    'credits', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'name', c.credited_name, 'channelId', c.channel_id, 'artistMbid', ca.musicbrainz_id
    )) order by c.position) from public.music_catalog_song_credits c
    left join public.music_catalog_artists ca on ca.id = c.artist_id
    where c.youtube_id = s.youtube_id), '[]'::jsonb))
  from public.music_catalog_songs s where s.youtube_id = p_youtube_id;
$$;

create function music_catalog_private.review_correction(p_id uuid, p_reviewer uuid, p_approve boolean) returns text
language plpgsql security invoker set search_path = '' as $$
declare
  item music_catalog_private.corrections%rowtype;
  current_edit timestamptz;
  selected_mbid uuid;
  current_version integer;
  video text;
begin
  select youtube_id into video from music_catalog_private.corrections where id = p_id;
  if not found then return 'missing'; end if;
  perform pg_advisory_xact_lock(hashtextextended('music_catalog_video:' || video, 0));
  select * into item from music_catalog_private.corrections where id = p_id for update;
  if item.state <> 'pending' then return 'already_reviewed'; end if;
  if not p_approve then
    update music_catalog_private.corrections set state = 'rejected', reviewed_by = p_reviewer,
      reviewed_at = now() where id = p_id;
    return 'rejected';
  end if;

  select edited_at, metadata_version into current_edit, current_version
    from public.music_catalog_songs where youtube_id = item.youtube_id;
  if current_edit is distinct from item.base_edited_at then return 'conflict'; end if;
  selected_mbid := nullif(item.proposed_data->>'recordingMbid', '')::uuid;
  delete from public.music_catalog_song_credits where youtube_id = item.youtube_id;
  perform public.publish_music_catalog_video_unchecked(item.youtube_id,
    item.proposed_data || jsonb_build_object('recordingChecked', true,
      'metadataVersion', greatest(current_version, (item.proposed_data->>'metadataVersion')::integer),
      'recordingStatus', case when selected_mbid is null then 'no_match' else 'matched' end,
      'recordingSource', 'manual'), null, false);
  update public.music_catalog_songs set edited_at = clock_timestamp(),
    recording_mbid = selected_mbid, recording_status = case when selected_mbid is null then 'no_match' else 'matched' end,
    recording_source = 'manual', recording_checked_at = now() where youtube_id = item.youtube_id;
  delete from music_catalog_private.recording_candidates where youtube_id = item.youtube_id;
  update music_catalog_private.corrections set state = 'published', reviewed_by = p_reviewer,
    reviewed_at = now() where id = p_id;
  return 'published';
end;
$$;

create function public.catalog_submit_correction(
  p_actor uuid, p_video text, p_base timestamptz, p_proposed jsonb, p_original_title text, p_admin boolean
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  prior jsonb;
  correction_id uuid;
  result text := 'pending';
begin
  -- Serialize the quota and duplicate check even when an account edits several videos at once.
  perform pg_advisory_xact_lock(hashtextextended('catalog_corrections_user:' || p_actor, 0));
  perform pg_advisory_xact_lock(hashtextextended('music_catalog_video:' || p_video, 0));
  prior := music_catalog_private.song_snapshot(p_video);
  if (prior->>'editedAt')::timestamptz is distinct from p_base then
    return jsonb_build_object('status', 'conflict');
  end if;
  if not p_admin and (select count(*) from music_catalog_private.corrections
    where submitted_by = p_actor and created_at >= now() - interval '1 hour') >= 20 then
    return jsonb_build_object('status', 'rate_limited');
  end if;
  if exists (select from music_catalog_private.corrections where youtube_id = p_video
    and submitted_by = p_actor and state = 'pending' and proposed_data = p_proposed) then
    return jsonb_build_object('status', 'pending');
  end if;
  if prior is not null and prior->>'title' = p_proposed->>'title'
    and prior->>'recordingMbid' is not distinct from p_proposed->>'recordingMbid'
    and prior->'credits' = p_proposed->'credits' then
    return jsonb_build_object('status', 'unchanged');
  end if;
  insert into music_catalog_private.corrections (youtube_id, submitted_by, base_edited_at, before_data, proposed_data)
    values (p_video, p_actor, p_base, coalesce(prior, jsonb_build_object('title', p_original_title)), p_proposed)
    returning id into correction_id;
  if p_admin or public.catalog_is_trusted_user(p_actor) then
    result := music_catalog_private.review_correction(correction_id, p_actor, true);
  end if;
  return jsonb_build_object('status', result, 'id', correction_id);
end;
$$;

-- The Edge Function verifies the admin's Google identity before invoking any of these operations.
create function public.catalog_admin_list(p_section text, p_query text, p_offset integer) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  needle text := lower(coalesce(p_query, ''));
  page integer := greatest(0, p_offset);
  result jsonb;
begin
  case p_section
    when 'songs' then
      select jsonb_agg(to_jsonb(row_data)) into result from (
        select s.youtube_id as "videoId", music_catalog_private.song_snapshot(s.youtube_id) as song,
          s.recording_status as "recordingStatus", s.recording_source as "recordingSource",
          array(select c.recording_mbid from music_catalog_private.recording_candidates c
            where c.youtube_id = s.youtube_id order by c.recording_mbid) as candidates
        from public.music_catalog_songs s
        where strpos(lower(concat_ws(' ', s.youtube_id, s.title, s.artist_credit, s.recording_mbid)), needle) > 0
        order by s.edited_at desc nulls last, s.youtube_id limit 31 offset page
      ) row_data;
    when 'artists' then
      select jsonb_agg(to_jsonb(row_data)) into result from (
        select c.youtube_id as "channelId", coalesce(c.name, a.name) as name,
          a.musicbrainz_id as "musicbrainzId", coalesce(a.id::text, c.youtube_id) as id
        from public.music_catalog_artist_channels c full join public.music_catalog_artists a on a.id = c.artist_id
        where strpos(lower(concat_ws(' ', c.youtube_id, c.name, a.name, a.musicbrainz_id)), needle) > 0
        order by coalesce(c.name, a.name), c.youtube_id, a.id limit 31 offset page
      ) row_data;
    when 'corrections' then
      select jsonb_agg(to_jsonb(row_data)) into result from (
        select c.id, c.youtube_id as "videoId", c.state, c.before_data as "before",
          c.proposed_data as "proposed", c.created_at as "createdAt", u.email as "submittedBy"
        from music_catalog_private.corrections c left join music_catalog_private.confirmed_users() u on u.id = c.submitted_by
        where strpos(lower(concat_ws(' ', c.id, c.youtube_id, c.state, c.before_data->>'title',
          c.proposed_data->>'title', c.proposed_data->>'reason', u.email)), needle) > 0
        order by (c.state = 'pending') desc, c.created_at desc, c.id limit 31 offset page
      ) row_data;
    when 'timings' then
      select jsonb_agg(to_jsonb(row_data)) into result from (
        select t.youtube_id as "videoId", t.analyzer, t.start_ms as "startMs", t.end_ms as "endMs",
          t.duration_ms as "durationMs", t.label, t.state, s.title
        from (
          select h.youtube_id, h.analyzer, h.start_ms, h.end_ms, h.duration_ms, h.label, 'published' as state
          from public.music_catalog_highlights h union all
          select c.youtube_id, c.analyzer, c.start_ms, c.end_ms, c.duration_ms, c.label, 'pending'
          from music_catalog_private.highlight_candidates c
        ) t join public.music_catalog_songs s on s.youtube_id = t.youtube_id
        where strpos(lower(concat_ws(' ', t.youtube_id, t.label, t.state, t.analyzer, s.title)), needle) > 0
        order by t.state, t.youtube_id, t.analyzer, t.start_ms, t.end_ms, t.duration_ms, t.label limit 31 offset page
      ) row_data;
    when 'users' then
      select jsonb_agg(to_jsonb(row_data)) into result from (
        select u.id, u.email, t.user_id is not null as trusted,
          (select count(*) from music_catalog_private.corrections where submitted_by = u.id) as corrections
        from music_catalog_private.confirmed_users() u left join music_catalog_private.trusted_users t on t.user_id = u.id
        where strpos(lower(concat_ws(' ', u.id, u.email)), needle) > 0
        order by (t.user_id is not null) desc, u.email, u.id limit 31 offset page
      ) row_data;
    else raise exception 'Unknown catalog section' using errcode = '22023';
  end case;
  return coalesce(result, '[]'::jsonb);
end;
$$;

create function public.catalog_admin_update(p_actor uuid, p_action text, p_data jsonb) returns text
language plpgsql security invoker set search_path = '' as $$
declare
  video text := p_data->>'videoId';
  channel text := p_data->>'channelId';
  analyzer_name text := p_data->>'analyzer';
  target_user uuid;
  target_mbid uuid;
  proposal jsonb;
begin
  case p_action
    when 'approve' then return music_catalog_private.review_correction((p_data->>'id')::uuid, p_actor, true);
    when 'reject' then return music_catalog_private.review_correction((p_data->>'id')::uuid, p_actor, false);
    when 'trust', 'untrust' then
      target_user := (p_data->>'userId')::uuid;
      if not exists (select from music_catalog_private.confirmed_users() where id = target_user) then return 'missing'; end if;
      if p_action = 'trust' then
        insert into music_catalog_private.trusted_users (user_id, trusted_by) values (target_user, p_actor)
          on conflict (user_id) do nothing;
      else
        delete from music_catalog_private.trusted_users where user_id = target_user;
      end if;
    when 'save-artist' then
      perform pg_advisory_xact_lock(hashtextextended('catalog_artist:' || channel, 0));
      if not exists (select from public.music_catalog_artist_channels where youtube_id = channel) then return 'missing'; end if;
      target_mbid := nullif(p_data->>'musicbrainzId', '')::uuid;
      perform public.publish_music_catalog_artist_unchecked(channel, p_data->>'name', target_mbid);
      if target_mbid is null then
        update public.music_catalog_artist_channels set artist_id = null where youtube_id = channel;
      end if;
      update public.music_catalog_artist_channels set edited_at = now() where youtube_id = channel;
    when 'clear-artist' then perform public.withdraw_music_catalog_artist(channel);
    when 'clear-song' then
      perform public.withdraw_music_catalog_video(video);
      -- Old proposals need a new visibility check before they can be used again.
      update music_catalog_private.corrections set state = 'rejected', reviewed_at = now(), reviewed_by = p_actor
        where youtube_id = video and state = 'pending';
    when 'approve-timing', 'reject-timing' then
      perform pg_advisory_xact_lock(hashtextextended('music_catalog_video:' || video, 0));
      select jsonb_build_object('analyzer', c.analyzer, 'startMs', c.start_ms, 'endMs', c.end_ms,
        'durationMs', c.duration_ms, 'label', c.label) into proposal
      from music_catalog_private.highlight_candidates c where c.youtube_id = video and c.analyzer = analyzer_name
        and c.start_ms = (p_data->>'startMs')::integer and c.end_ms = (p_data->>'endMs')::integer
        and c.duration_ms = (p_data->>'durationMs')::integer and c.label = p_data->>'label';
      if not found then return 'missing'; end if;
      if p_action = 'approve-timing' then
        perform public.publish_music_catalog_video(video, null, proposal, true);
      else
        delete from music_catalog_private.highlight_candidates c where c.youtube_id = video and c.analyzer = analyzer_name
          and c.start_ms = (p_data->>'startMs')::integer and c.end_ms = (p_data->>'endMs')::integer
          and c.duration_ms = (p_data->>'durationMs')::integer and c.label = p_data->>'label';
      end if;
    when 'clear-timing' then
      perform pg_advisory_xact_lock(hashtextextended('music_catalog_video:' || video, 0));
      delete from public.music_catalog_highlights where youtube_id = video and analyzer = analyzer_name
        and start_ms = (p_data->>'startMs')::integer and end_ms = (p_data->>'endMs')::integer
        and duration_ms = (p_data->>'durationMs')::integer and label = p_data->>'label';
      if not found then return 'missing'; end if;
    else raise exception 'Unknown catalog action' using errcode = '22023';
  end case;
  return 'updated';
end;
$$;

-- Preserve manually fixed artist links when the automated provider checks a channel again.
alter table public.music_catalog_artist_channels add column edited_at timestamptz;
alter function public.publish_music_catalog_artist(text, text, uuid) rename to publish_music_catalog_artist_unchecked;
create function public.publish_music_catalog_artist(p_youtube_id text, p_name text, p_musicbrainz_id uuid)
returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('catalog_artist:' || p_youtube_id, 0));
  if not exists (select from public.music_catalog_artist_channels where youtube_id = p_youtube_id and edited_at is not null) then
    perform public.publish_music_catalog_artist_unchecked(p_youtube_id, p_name, p_musicbrainz_id);
  end if;
end;
$$;

revoke all on function public.publish_music_catalog_video(text, jsonb, jsonb, boolean),
  public.publish_music_catalog_artist(text, text, uuid), public.catalog_is_trusted_user(uuid),
  public.catalog_submit_correction(uuid, text, timestamptz, jsonb, text, boolean),
  public.catalog_admin_list(text, text, integer), public.catalog_admin_update(uuid, text, jsonb),
  music_catalog_private.song_snapshot(text), music_catalog_private.review_correction(uuid, uuid, boolean),
  music_catalog_private.confirmed_users()
  from public, anon, authenticated;
grant execute on function public.publish_music_catalog_video(text, jsonb, jsonb, boolean),
  public.publish_music_catalog_artist(text, text, uuid), public.catalog_is_trusted_user(uuid),
  public.catalog_submit_correction(uuid, text, timestamptz, jsonb, text, boolean),
  public.catalog_admin_list(text, text, integer), public.catalog_admin_update(uuid, text, jsonb),
  music_catalog_private.song_snapshot(text), music_catalog_private.review_correction(uuid, uuid, boolean),
  music_catalog_private.confirmed_users()
  to service_role;
