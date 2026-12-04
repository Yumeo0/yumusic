alter table public.music_catalog_songs
  add column alternative_titles text[] check (cardinality(alternative_titles) <= 32),
  add column alternative_titles_override text[] check (cardinality(alternative_titles_override) <= 32);

alter table public.music_catalog_artist_channels
  add column alternative_names text[] check (cardinality(alternative_names) <= 32),
  add column alternative_names_override text[] check (cardinality(alternative_names_override) <= 32);

alter table public.music_catalog_artists
  add column alternative_names text[] check (cardinality(alternative_names) <= 32);

-- Keep the source order while dropping empty, duplicate, and canonical names.
create function music_catalog_private.catalog_aliases(names text[], canonical text)
returns text[] language sql immutable security invoker set search_path = '' as $$
  select array(
    select label from (
      select distinct on (lower(label)) label, position
      from (
        select normalize(btrim(name)) as label, position
        from unnest(names) with ordinality as entry(name, position)
      ) cleaned
      where char_length(label) between 1 and 512 and lower(label) <> lower(normalize(btrim(coalesce(canonical, ''))))
      order by lower(label), position
    ) unique_names order by position limit 32
  );
$$;

revoke all on function music_catalog_private.catalog_aliases(text[], text) from public, anon, authenticated;
grant execute on function music_catalog_private.catalog_aliases(text[], text) to service_role;

-- Recover the translations already present in published song metadata.
update public.music_catalog_songs set alternative_titles = music_catalog_private.catalog_aliases(
  array[title_metadata->'titles'->>'original', title_metadata->'titles'->>'translation'], title
)
where title_metadata->'titles'->>'original' <> title_metadata->'titles'->>'translation';

create function public.publish_music_catalog_artist_names(
  p_youtube_id text, p_name text, p_musicbrainz_id uuid, p_alternative_names text[], p_match_checked boolean
) returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('catalog_artist:' || p_youtube_id, 0));
  if p_match_checked then
    perform public.publish_music_catalog_artist(p_youtube_id, p_name, p_musicbrainz_id);
  else
    insert into public.music_catalog_artist_channels (youtube_id, name, verified_at)
    values (p_youtube_id, p_name, now()) on conflict (youtube_id) do nothing;
  end if;

  update public.music_catalog_artist_channels as c
    set alternative_names = music_catalog_private.catalog_aliases(
      p_alternative_names || array[p_name] || coalesce(c.alternative_names, '{}'), c.name
    )
    where c.youtube_id = p_youtube_id;
end;
$$;

revoke all on function public.publish_music_catalog_artist_names(text, text, uuid, text[], boolean)
  from public, anon, authenticated;
grant execute on function public.publish_music_catalog_artist_names(text, text, uuid, text[], boolean) to service_role;

create or replace function public.publish_music_catalog_video(
  p_youtube_id text, p_metadata jsonb, p_highlight jsonb, p_trusted boolean
) returns void language plpgsql security invoker set search_path = '' as $$
declare
  derived jsonb := nullif(p_metadata->'titleMetadata', 'null'::jsonb);
  alternatives jsonb := p_metadata->'alternativeTitles';
  incoming_version integer := (p_metadata->>'metadataVersion')::integer;
  derived_version integer := (derived->>'version')::integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('music_catalog_video:' || p_youtube_id, 0));
  if derived is not null and (derived_version is null or derived_version <= 0
    or derived_version is distinct from (p_metadata->>'metadataVersion')::integer) then
    raise exception 'Invalid song title metadata version' using errcode = '22023';
  end if;
  if exists (select from public.music_catalog_songs where youtube_id = p_youtube_id and edited_at is not null) then
    p_metadata := null;
  end if;
  perform public.publish_music_catalog_video_unchecked(p_youtube_id, p_metadata, p_highlight, p_trusted);
  if derived is not null or alternatives is not null then
    update public.music_catalog_songs s
      set title_metadata = coalesce(derived, s.title_metadata),
        alternative_titles = case when alternatives is null then s.alternative_titles
          else music_catalog_private.catalog_aliases(
            array(select jsonb_array_elements_text(alternatives)) || coalesce(s.alternative_titles, '{}'), s.title
          ) end
      where s.youtube_id = p_youtube_id
        and (s.metadata_version = incoming_version or s.edited_at is not null)
        and coalesce((s.title_metadata->>'version')::integer, 0) <= incoming_version;
  end if;
end;
$$;

create or replace function music_catalog_private.song_snapshot(p_youtube_id text) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'title', s.title, 'recordingMbid', s.recording_mbid, 'editedAt', s.edited_at, 'titleMetadata', s.title_metadata,
    'alternativeTitles', music_catalog_private.catalog_aliases(
      coalesce(s.alternative_titles_override, s.alternative_titles), s.title
    ),
    'classification', coalesce(s.classification_override, case when s.title_metadata is not null then
      jsonb_build_object(
        'tags', coalesce(s.title_metadata->'tags', '[]'::jsonb),
        'remixTypes', coalesce(s.title_metadata->'remixTypes', '[]'::jsonb),
        'mixNames', coalesce(s.title_metadata->'mixNames', '[]'::jsonb),
        'versions', coalesce(s.title_metadata->'versions', '[]'::jsonb),
        'credits', coalesce(s.title_metadata->'credits', '[]'::jsonb)
      ) end),
    'credits', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'name', c.credited_name, 'channelId', c.channel_id, 'artistMbid', ca.musicbrainz_id
    )) order by c.position) from public.music_catalog_song_credits c
    left join public.music_catalog_artists ca on ca.id = c.artist_id
    where c.youtube_id = s.youtube_id), '[]'::jsonb))
  from public.music_catalog_songs s where s.youtube_id = p_youtube_id;
$$;

create or replace function music_catalog_private.review_correction(p_id uuid, p_reviewer uuid, p_approve boolean) returns text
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
  -- Alias and classification edits keep the latest catalog title, credits and recording match.
  if not (found and item.proposed_data ?| array['classification', 'alternativeTitles']
    and item.before_data->>'title' is not distinct from item.proposed_data->>'title'
    and item.before_data->>'recordingMbid' is not distinct from item.proposed_data->>'recordingMbid'
    and item.before_data->'credits' is not distinct from item.proposed_data->'credits') then
    selected_mbid := nullif(item.proposed_data->>'recordingMbid', '')::uuid;
    delete from public.music_catalog_song_credits where youtube_id = item.youtube_id;
    perform public.publish_music_catalog_video_unchecked(item.youtube_id,
      item.proposed_data || jsonb_build_object('recordingChecked', true,
        'metadataVersion', greatest(current_version, (item.proposed_data->>'metadataVersion')::integer),
        'recordingStatus', case when selected_mbid is null then 'no_match' else 'matched' end,
        'recordingSource', 'manual'), null, false);
    update public.music_catalog_songs set recording_mbid = selected_mbid, recording_status = case when selected_mbid is null then 'no_match' else 'matched' end,
      recording_source = 'manual', recording_checked_at = now() where youtube_id = item.youtube_id;
    delete from music_catalog_private.recording_candidates where youtube_id = item.youtube_id;
  end if;
  update public.music_catalog_songs
    set edited_at = clock_timestamp(),
      classification_override = case when item.proposed_data ? 'classification'
        then item.proposed_data->'classification' else classification_override end,
      alternative_titles_override = case when item.proposed_data ? 'alternativeTitles'
        then music_catalog_private.catalog_aliases(array(select jsonb_array_elements_text(item.proposed_data->'alternativeTitles')), title)
        else alternative_titles_override end
    where youtube_id = video;
  update music_catalog_private.corrections set state = 'published', reviewed_by = p_reviewer,
    reviewed_at = now() where id = p_id;
  return 'published';
end;
$$;

create or replace function public.catalog_submit_correction(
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
    and prior->'credits' = p_proposed->'credits'
    and (not (p_proposed ? 'classification')
      or prior->'classification' is not distinct from p_proposed->'classification')
    and (not (p_proposed ? 'alternativeTitles')
      or prior->'alternativeTitles' is not distinct from p_proposed->'alternativeTitles') then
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

create or replace function public.catalog_admin_list(p_section text, p_query text, p_offset integer) returns jsonb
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
        where strpos(lower(concat_ws(' ', s.youtube_id, s.title, s.artist_credit, s.recording_mbid,
          array_to_string(coalesce(s.alternative_titles_override, s.alternative_titles), ' '))), needle) > 0
        order by s.edited_at desc nulls last, s.youtube_id limit 31 offset page
      ) row_data;
    when 'artists' then
      select jsonb_agg(to_jsonb(row_data)) into result from (
        select c.youtube_id as "channelId", coalesce(c.name, a.name) as name,
          a.musicbrainz_id as "musicbrainzId", coalesce(a.id::text, c.youtube_id) as id,
          music_catalog_private.catalog_aliases(names.alternatives, coalesce(c.name, a.name)) as "alternativeNames"
        from public.music_catalog_artist_channels c full join public.music_catalog_artists a on a.id = c.artist_id
        cross join lateral (select coalesce(c.alternative_names_override,
          coalesce(c.alternative_names, '{}') || coalesce(a.alternative_names, '{}')) as alternatives) names
        where strpos(lower(concat_ws(' ', c.youtube_id, c.name, a.name, a.musicbrainz_id,
          array_to_string(names.alternatives, ' '))), needle) > 0
        order by coalesce(c.name, a.name), c.youtube_id, a.id limit 31 offset page
      ) row_data;
    when 'corrections' then
      select jsonb_agg(to_jsonb(row_data)) into result from (
        select c.id, c.youtube_id as "videoId", c.state, c.before_data as "before",
          c.proposed_data as "proposed", c.created_at as "createdAt", u.email as "submittedBy"
        from music_catalog_private.corrections c left join music_catalog_private.confirmed_users() u on u.id = c.submitted_by
        where strpos(lower(concat_ws(' ', c.id, c.youtube_id, c.state, c.before_data->>'title',
          c.proposed_data->>'title', c.proposed_data->>'reason', u.email,
          c.before_data->>'alternativeTitles', c.proposed_data->>'alternativeTitles')), needle) > 0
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

create or replace function public.catalog_admin_update(p_actor uuid, p_action text, p_data jsonb) returns text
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
      update public.music_catalog_artist_channels set edited_at = now(),
        alternative_names_override = case when p_data ? 'alternativeNames'
          then music_catalog_private.catalog_aliases(array(select jsonb_array_elements_text(p_data->'alternativeNames')), name)
          else alternative_names_override end
        where youtube_id = channel;
    when 'save-artist-aliases' then
      update public.music_catalog_artists set
        alternative_names = music_catalog_private.catalog_aliases(array(select jsonb_array_elements_text(p_data->'alternativeNames')), name)
        where id = (p_data->>'id')::uuid;
      if not found then return 'missing'; end if;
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
