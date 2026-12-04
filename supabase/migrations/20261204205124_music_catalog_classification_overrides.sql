-- Manual classifications stay independent of metadata refreshed from YouTube.
alter table public.music_catalog_songs add column classification_override jsonb
  constraint music_catalog_song_classification_shape check (
    classification_override is null or (
      jsonb_typeof(classification_override) = 'object'
      and classification_override ?& array['tags', 'remixTypes', 'mixNames', 'versions', 'credits']
      and jsonb_typeof(classification_override->'tags') = 'array'
      and jsonb_typeof(classification_override->'remixTypes') = 'array'
      and jsonb_typeof(classification_override->'mixNames') = 'array'
      and jsonb_typeof(classification_override->'versions') = 'array'
      and jsonb_typeof(classification_override->'credits') = 'array'
      and octet_length(classification_override::text) <= 32768
    )
  );

create or replace function music_catalog_private.song_snapshot(p_youtube_id text) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'title', s.title, 'recordingMbid', s.recording_mbid, 'editedAt', s.edited_at, 'titleMetadata', s.title_metadata,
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
  -- Classification-only edits keep the latest catalog title, credits and recording match.
  if not (found and item.proposed_data ? 'classification'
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
        then item.proposed_data->'classification' else classification_override end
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
      or prior->'classification' is not distinct from p_proposed->'classification') then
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
