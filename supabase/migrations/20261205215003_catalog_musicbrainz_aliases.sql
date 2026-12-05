alter table public.music_catalog_artists
  add column musicbrainz_aliases jsonb check (
    case when musicbrainz_aliases is null then true
      when jsonb_typeof(musicbrainz_aliases) = 'array' then jsonb_array_length(musicbrainz_aliases) <= 32
      else false end
  );

alter table public.music_catalog_songs
  add column recording_aliases jsonb check (
    case when recording_aliases is null then true
      when jsonb_typeof(recording_aliases->'recordingMbid') = 'string'
        and jsonb_typeof(recording_aliases->'aliases') = 'array'
        then jsonb_array_length(recording_aliases->'aliases') <= 32
      else false end
  );

alter function public.publish_client_catalog_video(text, timestamptz, jsonb, jsonb, jsonb, integer)
  set schema music_catalog_private;

create function public.publish_client_catalog_video(
  p_youtube_id text, p_base_verified_at timestamptz, p_metadata jsonb,
  p_artists jsonb, p_channel_checks jsonb, p_channel_check_version integer
) returns text language plpgsql security invoker set search_path = '' as $$
declare
  result text;
  recording_names jsonb := p_metadata->'recordingAliases';
  artist_names record;
begin
  result := music_catalog_private.publish_client_catalog_video(
    p_youtube_id, p_base_verified_at, p_metadata, p_artists, p_channel_checks, p_channel_check_version
  );
  if result <> 'accepted' then return result; end if;

  if recording_names is not null then
    update public.music_catalog_songs
      set recording_aliases = recording_names
      where youtube_id = p_youtube_id
        and recording_mbid = (recording_names->>'recordingMbid')::uuid
        and recording_aliases is distinct from recording_names;
  end if;

  for artist_names in
    select artist.id, entry.aliases
    from jsonb_to_recordset(p_metadata->'artistAliases') as entry("artistMbid" uuid, aliases jsonb)
    join public.music_catalog_artists artist on artist.musicbrainz_id = entry."artistMbid"
    where exists (
      select from public.music_catalog_song_credits credit
      left join public.music_catalog_artist_channels channel
        on channel.youtube_id = credit.channel_id and channel.verified_at is not null
      where credit.youtube_id = p_youtube_id
        and artist.id in (credit.artist_id, channel.artist_id)
    )
    order by artist.id
  loop
    update public.music_catalog_artists set musicbrainz_aliases = artist_names.aliases
      where id = artist_names.id and musicbrainz_aliases is distinct from artist_names.aliases;
  end loop;

  return result;
end;
$$;

create function public.publish_client_catalog_artist(
  p_youtube_id text, p_name text, p_musicbrainz_id uuid, p_alternative_names text[], p_musicbrainz_aliases jsonb
) returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform public.publish_client_catalog_artist(p_youtube_id, p_name, p_musicbrainz_id, p_alternative_names);
  update public.music_catalog_artists artist set musicbrainz_aliases = p_musicbrainz_aliases
    from public.music_catalog_artist_channels channel
    where channel.youtube_id = p_youtube_id and channel.verified_at is not null
      and artist.id = channel.artist_id and artist.musicbrainz_id = p_musicbrainz_id
      and p_musicbrainz_aliases is not null and artist.musicbrainz_aliases is distinct from p_musicbrainz_aliases;
end;
$$;

revoke all on function public.publish_client_catalog_video(text, timestamptz, jsonb, jsonb, jsonb, integer),
  public.publish_client_catalog_artist(text, text, uuid, text[], jsonb) from public, anon, authenticated;
grant execute on function public.publish_client_catalog_video(text, timestamptz, jsonb, jsonb, jsonb, integer),
  public.publish_client_catalog_artist(text, text, uuid, text[], jsonb) to service_role;

create or replace function public.catalog_admin_list_artists(p_query text, p_offset integer)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with matches as (
    select distinct coalesce(a.id::text, c.youtube_id) as id, a.id as artist_id,
      case when a.id is null then c.youtube_id end as unlinked_channel,
      coalesce(a.name, c.name) as name, a.musicbrainz_id, a.alternative_names
    from public.music_catalog_artists a
    full join public.music_catalog_artist_channels c on c.artist_id = a.id
    where strpos(lower(concat_ws(' ', a.id, a.name, a.musicbrainz_id,
      array_to_string(a.alternative_names, ' '), c.youtube_id, c.name,
      case when a.id is null then array_to_string(coalesce(c.alternative_names_override, c.alternative_names), ' ') end)),
      lower(coalesce(p_query, ''))) > 0
  ),
  page as (
    select * from matches order by name, id limit 31 offset greatest(0, p_offset)
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', page.id,
    'artistId', page.artist_id,
    'name', page.name,
    'musicbrainzId', page.musicbrainz_id,
    'alternativeNames', music_catalog_private.catalog_aliases(page.alternative_names, page.name),
    'musicbrainzAliases', (select a.musicbrainz_aliases from public.music_catalog_artists a where a.id = page.artist_id),
    'channels', coalesce((
      select jsonb_agg(jsonb_build_object(
        'channelId', c.youtube_id,
        'name', c.name,
        'alternativeNames', case when page.artist_id is null then music_catalog_private.catalog_aliases(
          coalesce(c.alternative_names_override, c.alternative_names), c.name) else '{}'::text[] end
      ) order by c.name, c.youtube_id)
      from public.music_catalog_artist_channels c
      where c.artist_id = page.artist_id or c.youtube_id = page.unlinked_channel
    ), '[]'::jsonb)
  ) order by page.name, page.id), '[]'::jsonb)
  from page;
$$;
