alter table public.music_catalog_artists add column youtube_check_version integer;

create function public.save_music_catalog_musicbrainz_channel(
  p_artist_mbid uuid, p_youtube_id text, p_name text, p_alternative_names text[], p_lookup_version integer
) returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform public.save_music_catalog_musicbrainz_channel(p_artist_mbid, p_youtube_id, p_name, p_alternative_names);
  update public.music_catalog_artists
  set youtube_check_version = greatest(youtube_check_version, p_lookup_version)
  where musicbrainz_id = p_artist_mbid;
end;
$$;

revoke all on function public.save_music_catalog_musicbrainz_channel(uuid, text, text, text[], integer)
  from public, anon, authenticated;
grant execute on function public.save_music_catalog_musicbrainz_channel(uuid, text, text, text[], integer) to service_role;
