alter table public.music_catalog_song_credits add column role text
  check (role in ('primary', 'additional', 'featured'));

create function music_catalog_private.derived_credit_role(metadata jsonb, p_name text, p_position integer)
returns text language sql immutable security invoker set search_path = '' as $$
  select case when jsonb_typeof(metadata->'featuredArtists') = 'array' then
    case when exists (
      select from jsonb_array_elements_text(metadata->'featuredArtists') as featured(name)
      where lower(normalize(btrim(featured.name))) = lower(normalize(btrim(p_name)))
    ) then 'featured' when p_position = 0 then 'primary' else 'additional' end
  end;
$$;

-- Older rows without parsed title metadata can still use the client's title parser.
update public.music_catalog_song_credits credit
set role = music_catalog_private.derived_credit_role(song.title_metadata, credit.credited_name, credit.position)
from public.music_catalog_songs song
where song.youtube_id = credit.youtube_id and jsonb_typeof(song.title_metadata->'featuredArtists') = 'array';

-- Keep the existing publisher responsible for song, recording, and artist identities.
alter function public.publish_music_catalog_video_unchecked(text, jsonb, jsonb, boolean)
  set schema music_catalog_private;

create function public.publish_music_catalog_video_unchecked(
  p_youtube_id text, p_metadata jsonb, p_highlight jsonb, p_trusted boolean
) returns void language plpgsql security invoker set search_path = '' as $$
declare
  prior public.music_catalog_song_credits[];
begin
  perform pg_advisory_xact_lock(hashtextextended('music_catalog_video:' || p_youtube_id, 0));
  if p_metadata is not null then
    select array_agg(c) into prior from public.music_catalog_song_credits c where c.youtube_id = p_youtube_id;
  end if;
  perform music_catalog_private.publish_music_catalog_video_unchecked(p_youtube_id, p_metadata, p_highlight, p_trusted);
  if p_metadata is null or not exists (
    select from public.music_catalog_songs
    where youtube_id = p_youtube_id and metadata_version = (p_metadata->>'metadataVersion')::integer
  ) then return; end if;

  with billing as (
    select credit.position, coalesce(
      entry->>'role',
      previous.role,
      music_catalog_private.derived_credit_role(p_metadata->'titleMetadata', credit.credited_name, credit.position)
    ) as role
    from public.music_catalog_song_credits credit
    join jsonb_array_elements(p_metadata->'credits') with ordinality as proposed(entry, ordinal)
      on credit.position = ordinal - 1
    left join unnest(prior) previous
      on previous.position = credit.position and previous.credited_name = credit.credited_name
      and (previous.artist_id is null or previous.artist_id = credit.artist_id)
      and (previous.channel_id is null or previous.channel_id = credit.channel_id)
    where credit.youtube_id = p_youtube_id
  )
  update public.music_catalog_song_credits credit set role = billing.role
  from billing
  where credit.youtube_id = p_youtube_id and credit.position = billing.position
    and credit.role is distinct from billing.role;
end;
$$;

create function music_catalog_private.credit_identities(credits jsonb)
returns jsonb language sql immutable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(entry - 'role' order by position), '[]'::jsonb)
  from jsonb_array_elements(credits) with ordinality as credit(entry, position);
$$;

-- Corrections submitted by older clients leave roles out. Match by credit identity,
-- using the original position to disambiguate any repeated credit.
create function music_catalog_private.with_existing_credit_roles(credits jsonb, prior jsonb)
returns jsonb language sql immutable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(
    case when credit.entry ? 'role' or matched.role is null then credit.entry
      else credit.entry || jsonb_build_object('role', matched.role) end order by credit.position
  ), '[]'::jsonb)
  from jsonb_array_elements(credits) with ordinality as credit(entry, position)
  left join lateral (
    select coalesce(
      max(entry->>'role') filter (where position = credit.position),
      case when count(distinct entry->>'role') = 1 then max(entry->>'role') end
    ) as role
    from jsonb_array_elements(prior) with ordinality as previous(entry, position)
    where previous.entry - 'role' = credit.entry - 'role'
  ) matched on true;
$$;

revoke all on function
  public.publish_music_catalog_video_unchecked(text, jsonb, jsonb, boolean),
  music_catalog_private.derived_credit_role(jsonb, text, integer),
  music_catalog_private.credit_identities(jsonb),
  music_catalog_private.with_existing_credit_roles(jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function
  public.publish_music_catalog_video_unchecked(text, jsonb, jsonb, boolean),
  music_catalog_private.derived_credit_role(jsonb, text, integer),
  music_catalog_private.credit_identities(jsonb),
  music_catalog_private.with_existing_credit_roles(jsonb, jsonb)
  to service_role;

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
      'name', c.credited_name, 'channelId', c.channel_id, 'artistMbid', ca.musicbrainz_id, 'role', c.role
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
  before_credits jsonb;
  proposed_credits jsonb;
  current_credits jsonb;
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
  before_credits := item.before_data->'credits';
  proposed_credits := item.proposed_data->'credits';
  current_credits := music_catalog_private.song_snapshot(video)->'credits';

  -- Changes to billing, aliases, and classification retain the latest recording match.
  if current_credits is not null
    and item.before_data->>'title' is not distinct from item.proposed_data->>'title'
    and item.before_data->>'recordingMbid' is not distinct from item.proposed_data->>'recordingMbid'
    and music_catalog_private.credit_identities(before_credits) = music_catalog_private.credit_identities(proposed_credits) then
    proposed_credits := music_catalog_private.with_existing_credit_roles(proposed_credits, before_credits);
    if before_credits is distinct from proposed_credits then
      if music_catalog_private.credit_identities(current_credits) <> music_catalog_private.credit_identities(before_credits) then
        return 'conflict';
      end if;
      update public.music_catalog_song_credits credit set role = proposed.entry->>'role'
      from jsonb_array_elements(proposed_credits) with ordinality as proposed(entry, ordinal)
      where credit.youtube_id = video and credit.position = proposed.ordinal - 1
        and proposed.entry->>'role' is distinct from (before_credits->credit.position)->>'role';
    end if;
  else
    selected_mbid := nullif(item.proposed_data->>'recordingMbid', '')::uuid;
    proposed_credits := music_catalog_private.with_existing_credit_roles(proposed_credits, current_credits);
    delete from public.music_catalog_song_credits where youtube_id = video;
    perform public.publish_music_catalog_video_unchecked(video,
      item.proposed_data || jsonb_build_object('credits', proposed_credits, 'recordingChecked', true,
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
    and prior->'credits' = music_catalog_private.with_existing_credit_roles(p_proposed->'credits', prior->'credits')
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
