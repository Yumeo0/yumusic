alter table public.music_catalog_artists add column youtube_checked_at timestamptz;

alter table music_catalog_private.jobs drop constraint jobs_check;
alter table music_catalog_private.jobs add constraint jobs_check check (
  (kind = 'video' and target ~ '^[A-Za-z0-9_-]{11}$')
  or (kind = 'artist' and target ~ '^UC[A-Za-z0-9_-]{22}$')
  or (kind = 'musicbrainz_artist' and target ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
);

-- A lookup can finish without a usable channel. Keep that result on the artist
-- so other songs with the same credit do not repeat the lookup.
create function public.save_music_catalog_musicbrainz_channel(
  p_artist_mbid uuid, p_youtube_id text, p_name text, p_alternative_names text[]
) returns void language plpgsql security invoker set search_path = '' as $$
declare
  identity_id uuid;
begin
  if p_youtube_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('catalog_artist:' || p_youtube_id, 0));
  end if;
  select id into identity_id from public.music_catalog_artists where musicbrainz_id = p_artist_mbid;
  if not found then return; end if;

  if p_youtube_id is not null and not exists (
    select from public.music_catalog_artist_channels channel
    where channel.youtube_id = p_youtube_id
      and (channel.edited_at is not null or (channel.artist_id is not null and channel.artist_id <> identity_id))
  ) then
    perform public.publish_music_catalog_artist_names(p_youtube_id, p_name, p_artist_mbid, p_alternative_names, true);
  end if;

  update public.music_catalog_artists set youtube_checked_at = now() where id = identity_id;
end;
$$;

revoke all on function public.save_music_catalog_musicbrainz_channel(uuid, text, text, text[])
  from public, anon, authenticated;
grant execute on function public.save_music_catalog_musicbrainz_channel(uuid, text, text, text[]) to service_role;
