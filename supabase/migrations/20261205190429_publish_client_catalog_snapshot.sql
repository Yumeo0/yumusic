create function public.publish_client_catalog_artist(
  p_youtube_id text, p_name text, p_musicbrainz_id uuid, p_alternative_names text[]
) returns void language plpgsql security invoker set search_path = '' as $$
declare
  artist_mbid uuid;
  channel_edit timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended('catalog_artist:' || p_youtube_id, 0));
  select artist.musicbrainz_id, channel.edited_at into artist_mbid, channel_edit
  from public.music_catalog_artist_channels channel
  left join public.music_catalog_artists artist on artist.id = channel.artist_id
  where channel.youtube_id = p_youtube_id;
  if channel_edit is not null then return; end if;
  perform public.publish_music_catalog_artist_names(
    p_youtube_id, p_name, coalesce(artist_mbid, p_musicbrainz_id), p_alternative_names, true
  );
end;
$$;

create function public.publish_client_catalog_video(
  p_youtube_id text, p_base_verified_at timestamptz, p_metadata jsonb,
  p_artists jsonb, p_channel_checks jsonb, p_channel_check_version integer
) returns text language plpgsql security invoker set search_path = '' as $$
declare
  current_verification timestamptz;
  current_edit timestamptz;
  artist record;
  channel_check record;
begin
  perform pg_advisory_xact_lock(hashtextextended('music_catalog_video:' || p_youtube_id, 0));
  select verified_at, edited_at into current_verification, current_edit
    from public.music_catalog_songs where youtube_id = p_youtube_id;
  if current_verification is distinct from p_base_verified_at then
    return 'cached';
  end if;

  if current_edit is null then
    perform public.publish_music_catalog_video(p_youtube_id, p_metadata, null, false);
  end if;

  for artist in
    select * from jsonb_to_recordset(p_artists) as entry(
      "youtubeId" text, name text, "artistMbid" uuid, "alternativeNames" text[]
    ) where current_edit is null or exists (
      select from public.music_catalog_song_credits c
      left join public.music_catalog_artists a on a.id = c.artist_id
      where c.youtube_id = p_youtube_id and c.channel_id = entry."youtubeId"
        and (entry."artistMbid" is null or entry."artistMbid" = a.musicbrainz_id)
    ) order by entry."youtubeId"
  loop
    perform public.publish_client_catalog_artist(artist."youtubeId", artist.name, artist."artistMbid", artist."alternativeNames");
  end loop;

  for channel_check in
    select * from jsonb_to_recordset(p_channel_checks) as entry("artistMbid" uuid, channel jsonb)
    where exists (
      select from public.music_catalog_song_credits c
      join public.music_catalog_artists a on a.id = c.artist_id
      where c.youtube_id = p_youtube_id and a.musicbrainz_id = entry."artistMbid"
    )
    order by entry.channel->>'youtubeId', entry."artistMbid"
  loop
    perform public.save_music_catalog_musicbrainz_channel(
      channel_check."artistMbid", channel_check.channel->>'youtubeId', channel_check.channel->>'name',
      array(select jsonb_array_elements_text(channel_check.channel->'alternativeNames')),
      p_channel_check_version
    );
  end loop;

  return 'accepted';
end;
$$;

revoke all on function public.publish_client_catalog_artist(text, text, uuid, text[]),
  public.publish_client_catalog_video(text, timestamptz, jsonb, jsonb, jsonb, integer)
  from public, anon, authenticated;
grant execute on function public.publish_client_catalog_artist(text, text, uuid, text[]),
  public.publish_client_catalog_video(text, timestamptz, jsonb, jsonb, jsonb, integer)
  to service_role;
