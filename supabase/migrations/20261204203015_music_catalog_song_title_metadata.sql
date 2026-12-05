alter table public.music_catalog_songs
  add column title_metadata jsonb check (
    jsonb_typeof(title_metadata) = 'object'
    and jsonb_typeof(title_metadata->'version') = 'number'
    and octet_length(title_metadata::text) <= 32768
  );

-- Keep publication atomic with the song, and keep source-derived metadata on manual corrections.
create or replace function public.publish_music_catalog_video(
  p_youtube_id text, p_metadata jsonb, p_highlight jsonb, p_trusted boolean
) returns void language plpgsql security invoker set search_path = '' as $$
declare
  derived jsonb := nullif(p_metadata->'titleMetadata', 'null'::jsonb);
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
  if derived is not null then
    update public.music_catalog_songs s set title_metadata = derived
      where s.youtube_id = p_youtube_id
        and (s.metadata_version = derived_version or s.edited_at is not null)
        and coalesce((s.title_metadata->>'version')::integer, 0) <= derived_version;
  end if;
end;
$$;

create or replace function music_catalog_private.song_snapshot(p_youtube_id text) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'title', s.title, 'recordingMbid', s.recording_mbid, 'editedAt', s.edited_at, 'titleMetadata', s.title_metadata,
    'credits', coalesce((select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'name', c.credited_name, 'channelId', c.channel_id, 'artistMbid', ca.musicbrainz_id
    )) order by c.position) from public.music_catalog_song_credits c
    left join public.music_catalog_artists ca on ca.id = c.artist_id
    where c.youtube_id = s.youtube_id), '[]'::jsonb))
  from public.music_catalog_songs s where s.youtube_id = p_youtube_id;
$$;
