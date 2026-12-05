create function public.catalog_admin_list_artists(p_query text, p_offset integer)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with matches as (
    select distinct coalesce(a.id::text, c.youtube_id) as id, a.id as artist_id,
      case when a.id is null then c.youtube_id end as unlinked_channel,
      coalesce(a.name, c.name) as name, a.musicbrainz_id, a.alternative_names
    from public.music_catalog_artists a
    full join public.music_catalog_artist_channels c on c.artist_id = a.id
    where strpos(lower(concat_ws(' ', a.id, a.name, a.musicbrainz_id,
      array_to_string(a.alternative_names, ' '), c.youtube_id, c.name,
      array_to_string(coalesce(c.alternative_names_override, c.alternative_names), ' '))),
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
    'channels', coalesce((
      select jsonb_agg(jsonb_build_object(
        'channelId', c.youtube_id,
        'name', c.name,
        'alternativeNames', music_catalog_private.catalog_aliases(
          coalesce(c.alternative_names_override, c.alternative_names), c.name)
      ) order by c.name, c.youtube_id)
      from public.music_catalog_artist_channels c
      where c.artist_id = page.artist_id or c.youtube_id = page.unlinked_channel
    ), '[]'::jsonb)
  ) order by page.name, page.id), '[]'::jsonb)
  from page;
$$;

revoke all on function public.catalog_admin_list_artists(text, integer)
  from public, anon, authenticated;
grant execute on function public.catalog_admin_list_artists(text, integer) to service_role;
