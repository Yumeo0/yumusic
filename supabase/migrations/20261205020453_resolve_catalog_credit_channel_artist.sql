-- Credits can predate the channel's MusicBrainz link. Resolve it at read time.
create function public.catalog_credit_channel_artist(credit public.music_catalog_song_credits)
returns setof public.music_catalog_artists rows 1
language sql stable security invoker set search_path = '' as $$
  select artist.*
  from public.music_catalog_artist_channels channel
  join public.music_catalog_artists artist on artist.id = channel.artist_id
  where channel.youtube_id = credit.channel_id
    and channel.verified_at is not null
    and artist.musicbrainz_id is not null
    and not exists (
      select from public.music_catalog_artists credited
      where credited.id = credit.artist_id and credited.musicbrainz_id is not null
    );
$$;

revoke all on function public.catalog_credit_channel_artist(public.music_catalog_song_credits) from public;
grant execute on function public.catalog_credit_channel_artist(public.music_catalog_song_credits)
  to anon, authenticated, service_role;
