-- A recorded artist credit can identify a verified channel even when MusicBrainz
-- has no channel relationship. Consider all matching credits for the channel.
create function music_catalog_private.link_artists_from_recordings(p_channels text[])
returns void language sql security invoker set search_path = '' as $$
  with agreed_artists as (
    select channel.youtube_id, channel.name, (array_agg(distinct credit.artist_id))[1] as artist_id
    from public.music_catalog_artist_channels channel
    join public.music_catalog_song_credits credit on credit.channel_id = channel.youtube_id
    join public.music_catalog_songs song on song.youtube_id = credit.youtube_id
    join public.music_catalog_artists artist on artist.id = credit.artist_id
    where channel.youtube_id = any(p_channels)
      and channel.verified_at is not null and channel.artist_id is null and channel.edited_at is null
      and song.verified_at is not null and song.edited_at is null
      and song.recording_mbid is not null and song.recording_status = 'matched'
      and song.recording_source in ('metadata', 'youtube_url')
      and artist.musicbrainz_id is not null
      and exists (
        select from unnest(array[channel.name] || coalesce(channel.alternative_names, '{}')) as alias(name)
        where lower(normalize(btrim(alias.name))) = lower(normalize(btrim(credit.credited_name)))
      )
    group by channel.youtube_id, channel.name
    having count(distinct credit.artist_id) = 1
  )
  update public.music_catalog_artist_channels channel
    set artist_id = match.artist_id, checked_at = coalesce(channel.checked_at, now())
    from agreed_artists match
    where channel.youtube_id = match.youtube_id and channel.name = match.name
      and channel.verified_at is not null and channel.artist_id is null and channel.edited_at is null;
$$;

revoke all on function music_catalog_private.link_artists_from_recordings(text[]) from public, anon, authenticated;
grant execute on function music_catalog_private.link_artists_from_recordings(text[]) to service_role;

create or replace function public.publish_music_catalog_artist_names(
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

  if p_musicbrainz_id is null then
    perform music_catalog_private.link_artists_from_recordings(array[p_youtube_id]);
  end if;
end;
$$;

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
  if p_metadata->>'recordingStatus' = 'matched' and p_metadata->>'recordingSource' in ('metadata', 'youtube_url') then
    perform music_catalog_private.link_artists_from_recordings(array(
      select distinct c.channel_id from public.music_catalog_song_credits c
      where c.youtube_id = p_youtube_id and c.channel_id is not null
    ));
  end if;
end;
$$;

-- Reconcile matches already collected by both providers.
select music_catalog_private.link_artists_from_recordings(array(
  select youtube_id from public.music_catalog_artist_channels
  where verified_at is not null and artist_id is null and edited_at is null
));
