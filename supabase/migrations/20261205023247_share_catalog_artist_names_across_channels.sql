alter table public.music_catalog_artists add column names_edited_at timestamptz;

-- Adopt existing channel names on the artist. Channel-local manual edits take precedence.
with names as (
  select a.id, a.name, coalesce(a.alternative_names, '{}') || array(
    select alias.name
    from public.music_catalog_artist_channels c
    cross join lateral unnest(array[c.name] || coalesce(c.alternative_names, '{}'))
      with ordinality as alias(name, position)
    where c.artist_id = a.id and c.verified_at is not null
    order by c.youtube_id, alias.position
  ) as automatic, case when exists (
    select from public.music_catalog_artist_channels c
    where c.artist_id = a.id and c.alternative_names_override is not null
      and c.verified_at is not null
  ) then array(
    select alias.name
    from public.music_catalog_artist_channels c
    cross join lateral unnest(c.alternative_names_override)
      with ordinality as alias(name, position)
    where c.artist_id = a.id and c.verified_at is not null
    order by c.youtube_id, alias.position
  ) end as manual
  from public.music_catalog_artists a
  where exists (select from public.music_catalog_artist_channels c
    where c.artist_id = a.id and c.verified_at is not null)
)
update public.music_catalog_artists a
set alternative_names = music_catalog_private.catalog_aliases(coalesce(names.manual, names.automatic), a.name),
    names_edited_at = case when names.manual is not null then now() end
from names where a.id = names.id;

update public.music_catalog_artist_channels
set alternative_names_override = null
where artist_id is not null and verified_at is not null and alternative_names_override is not null;

create function music_catalog_private.share_linked_artist_names() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.artist_id is null or new.verified_at is null then return new; end if;

  if new.alternative_names_override is not null then
    -- Older clients can still submit a channel edit. Save its aliases on the artist.
    -- When a channel first links, retain any manual list already curated for the artist.
    update public.music_catalog_artists a
    set alternative_names = music_catalog_private.catalog_aliases(new.alternative_names_override, a.name),
        names_edited_at = clock_timestamp()
    where a.id = new.artist_id and (
      a.names_edited_at is null or (
        tg_op = 'UPDATE' and old.artist_id = new.artist_id and old.verified_at is not null
      )
    );
    new.alternative_names_override := null;
  else
    update public.music_catalog_artists a
    set alternative_names = music_catalog_private.catalog_aliases(
      coalesce(a.alternative_names, '{}') || array[new.name] || coalesce(new.alternative_names, '{}'), a.name)
    where a.id = new.artist_id and a.names_edited_at is null
      and a.alternative_names is distinct from music_catalog_private.catalog_aliases(
        coalesce(a.alternative_names, '{}') || array[new.name] || coalesce(new.alternative_names, '{}'), a.name);
  end if;
  return new;
end;
$$;

revoke all on function music_catalog_private.share_linked_artist_names() from public, anon, authenticated;
grant execute on function music_catalog_private.share_linked_artist_names() to service_role;

create trigger share_linked_artist_names
before insert or update of artist_id, name, verified_at, alternative_names, alternative_names_override
on public.music_catalog_artist_channels
for each row execute function music_catalog_private.share_linked_artist_names();

alter table public.music_catalog_artist_channels add constraint linked_artist_names_are_shared
  check (artist_id is null or verified_at is null or alternative_names_override is null);

alter function public.catalog_admin_update(uuid, text, jsonb) set schema music_catalog_private;

create function public.catalog_admin_update(p_actor uuid, p_action text, p_data jsonb)
returns text language plpgsql security invoker set search_path = '' as $$
begin
  if p_action = 'save-artist-aliases' then
    update public.music_catalog_artists a
    set name = coalesce(p_data->>'name', a.name),
        alternative_names = music_catalog_private.catalog_aliases(
          array(select jsonb_array_elements_text(p_data->'alternativeNames')),
          coalesce(p_data->>'name', a.name)),
        names_edited_at = clock_timestamp()
    where a.id = (p_data->>'id')::uuid;
    return case when found then 'updated' else 'missing' end;
  end if;
  return music_catalog_private.catalog_admin_update(p_actor, p_action, p_data);
end;
$$;

revoke all on function public.catalog_admin_update(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.catalog_admin_update(uuid, text, jsonb) to service_role;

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

-- Older clients still request flat channel rows. Give them the same artist aliases.
alter function public.catalog_admin_list(text, text, integer) set schema music_catalog_private;

create function public.catalog_admin_list(p_section text, p_query text, p_offset integer)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select case when p_section = 'artists' then coalesce((
    select jsonb_agg(to_jsonb(row_data) order by row_data.name, row_data."channelId", row_data.id)
    from (
      select c.youtube_id as "channelId", coalesce(c.name, a.name) as name,
        a.musicbrainz_id as "musicbrainzId", coalesce(a.id::text, c.youtube_id) as id,
        names.aliases as "alternativeNames"
      from public.music_catalog_artist_channels c full join public.music_catalog_artists a on a.id = c.artist_id
      cross join lateral (select case when a.id is not null then coalesce(a.alternative_names, '{}')
        else music_catalog_private.catalog_aliases(coalesce(c.alternative_names_override, c.alternative_names), c.name)
      end as aliases) names
      where strpos(lower(concat_ws(' ', c.youtube_id, c.name, a.name, a.musicbrainz_id,
        array_to_string(names.aliases, ' '))), lower(coalesce(p_query, ''))) > 0
      order by coalesce(c.name, a.name), c.youtube_id, a.id limit 31 offset greatest(0, p_offset)
    ) row_data
  ), '[]'::jsonb) else music_catalog_private.catalog_admin_list(p_section, p_query, p_offset) end;
$$;

revoke all on function public.catalog_admin_list(text, text, integer) from public, anon, authenticated;
grant execute on function public.catalog_admin_list(text, text, integer) to service_role;
