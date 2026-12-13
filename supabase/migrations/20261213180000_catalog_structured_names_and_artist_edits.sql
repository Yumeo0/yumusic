create function music_catalog_private.valid_catalog_language(lang text)
returns boolean language sql immutable security invoker set search_path = '' as $$
  select lang is null or lang ~ '^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,3}$';
$$;

create function music_catalog_private.valid_name_entries(entries jsonb, allow_legal boolean)
returns boolean language sql immutable security invoker set search_path = '' as $$
  select case when entries is null then true
    when jsonb_typeof(entries) <> 'array' then false
    else jsonb_array_length(entries) <= 32 and not exists (
      select from jsonb_array_elements(entries) e where (
        jsonb_typeof(e) = 'object'
        and jsonb_typeof(e->'value') = 'string'
        and char_length(btrim(e->>'value')) between 1 and 512
        and (e->>'type' in ('original','translation','romanization','alias')
          or (allow_legal and e->>'type' = 'legal'))
        and (not (e ? 'language') or (jsonb_typeof(e->'language') = 'string'
          and music_catalog_private.valid_catalog_language(e->>'language')))
        and (not (e ? 'primary') or jsonb_typeof(e->'primary') = 'boolean')
      ) is not true
    ) end;
$$;

-- Keep the first spelling and position. A specific type upgrades a generic alias,
-- and duplicates can supply a missing language or primary flag.
create function music_catalog_private.normalize_name_entries(entries jsonb, canonical text, allow_legal boolean)
returns jsonb language sql immutable security invoker set search_path = '' as $$
  with cleaned as (
    select normalize(btrim(e->>'value')) as label, e->>'type' as kind,
      e->>'language' as lang, e->'primary' = 'true'::jsonb as preferred, pos
    from jsonb_array_elements(entries) with ordinality as source(e, pos)
    where jsonb_typeof(e->'value') = 'string'
      and (e->>'type' in ('original','translation','romanization','alias')
        or (allow_legal and e->>'type' = 'legal'))
  ), merged as (
    select min(pos) as pos, jsonb_strip_nulls(jsonb_build_object(
      'value', (array_agg(label order by pos))[1],
      'type', (array_agg(kind order by kind = 'alias', pos))[1],
      'language', (array_agg(lang order by kind = 'alias', pos) filter (where lang is not null))[1],
      'primary', nullif(bool_or(preferred), false)
    )) as entry
    from cleaned
    where char_length(label) between 1 and 512
      and lower(label) <> lower(normalize(btrim(coalesce(canonical, ''))))
    group by lower(label) order by min(pos) limit 32
  )
  select case when entries is not null then coalesce(jsonb_agg(entry order by pos), '[]'::jsonb) end from merged;
$$;

create function music_catalog_private.name_entry_values(entries jsonb, canonical text)
returns text[] language sql immutable security invoker set search_path = '' as $$
  select music_catalog_private.catalog_aliases(
    array(select e->>'value' from jsonb_array_elements(entries) e where e->>'type' is distinct from 'legal'),
    canonical
  );
$$;

create function music_catalog_private.alias_entries(names text[], canonical text)
returns jsonb language sql immutable security invoker set search_path = '' as $$
  select case when names is not null then to_jsonb(array(
    select jsonb_build_object('value', label, 'type', 'alias')
    from unnest(music_catalog_private.catalog_aliases(names, canonical)) label
  )) end;
$$;

alter table public.music_catalog_songs
  add column title_language text check (music_catalog_private.valid_catalog_language(title_language)),
  add column title_type text check (title_type is null or title_type in ('original','translation','romanization','alias')),
  add column alternative_title_entries jsonb check (music_catalog_private.valid_name_entries(alternative_title_entries, false)),
  add column alternative_title_entries_override jsonb check (music_catalog_private.valid_name_entries(alternative_title_entries_override, false));

alter table public.music_catalog_artists
  add column name_language text check (music_catalog_private.valid_catalog_language(name_language)),
  add column name_type text check (name_type is null or name_type in ('original','translation','romanization','alias','legal')),
  add column alternative_name_entries jsonb check (music_catalog_private.valid_name_entries(alternative_name_entries, true)),
  add column edited_at timestamptz;

alter table public.music_catalog_artist_channels
  add column name_language text check (music_catalog_private.valid_catalog_language(name_language)),
  add column name_type text check (name_type is null or name_type in ('original','translation','romanization','alias','legal')),
  add column alternative_name_entries jsonb check (music_catalog_private.valid_name_entries(alternative_name_entries, true)),
  add column alternative_name_entries_override jsonb check (music_catalog_private.valid_name_entries(alternative_name_entries_override, true)),
  add constraint linked_artist_entries_are_shared
    check (artist_id is null or verified_at is null or alternative_name_entries_override is null);

-- NULL means enrichment is pending. An empty array records a completed lookup or explicit clear.
update public.music_catalog_songs set
  alternative_title_entries = music_catalog_private.alias_entries(alternative_titles, title),
  alternative_title_entries_override = music_catalog_private.alias_entries(alternative_titles_override, title)
where alternative_titles is not null or alternative_titles_override is not null;

update public.music_catalog_artists set
  alternative_name_entries = music_catalog_private.alias_entries(alternative_names, name),
  edited_at = names_edited_at
where alternative_names is not null or names_edited_at is not null;

update public.music_catalog_artist_channels set
  alternative_name_entries = music_catalog_private.alias_entries(alternative_names, name),
  alternative_name_entries_override = music_catalog_private.alias_entries(alternative_names_override, name)
where alternative_names is not null or alternative_names_override is not null;

create table music_catalog_private.artist_corrections (
  id uuid primary key default gen_random_uuid(),
  artist_id uuid references public.music_catalog_artists(id) on delete set null,
  channel_id text check (channel_id is null or channel_id ~ '^UC[A-Za-z0-9_-]{22}$'),
  submitted_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  base_edited_at timestamptz,
  before_data jsonb not null,
  proposed_data jsonb not null,
  state text not null default 'pending' check (state in ('pending','published','rejected')),
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  check (artist_id is not null or channel_id is not null)
);
create index artist_corrections_review_idx on music_catalog_private.artist_corrections (state, created_at desc, id);
create index artist_corrections_submitter_idx on music_catalog_private.artist_corrections (submitted_by, created_at desc);
create index artist_corrections_artist_idx on music_catalog_private.artist_corrections (artist_id);
create index artist_corrections_channel_idx on music_catalog_private.artist_corrections (channel_id);
create index artist_corrections_reviewer_idx on music_catalog_private.artist_corrections (reviewed_by);

alter table music_catalog_private.artist_corrections enable row level security;
revoke all on music_catalog_private.artist_corrections from public, anon, authenticated;
grant select, insert, update, delete on music_catalog_private.artist_corrections to service_role;

-- Legacy publishers may still write just text[]. Keep the channel's source names
-- separate from manual overrides and share only verified links.
create or replace function music_catalog_private.share_linked_artist_names() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  artist public.music_catalog_artists%rowtype;
  entries jsonb;
  edited timestamptz;
begin
  if new.alternative_names is not null and (new.alternative_name_entries is null or
      (tg_op = 'UPDATE' and new.alternative_names is distinct from old.alternative_names
        and new.alternative_name_entries is not distinct from old.alternative_name_entries)) then
    new.alternative_name_entries := music_catalog_private.normalize_name_entries(
      music_catalog_private.alias_entries(new.alternative_names, new.name)
        || coalesce(new.alternative_name_entries, '[]'), new.name, true);
  end if;
  if new.alternative_name_entries is not null then
    new.alternative_names := music_catalog_private.name_entry_values(new.alternative_name_entries, new.name);
  end if;
  if new.alternative_names_override is not null and (new.alternative_name_entries_override is null or
      (tg_op = 'UPDATE' and new.alternative_names_override is distinct from old.alternative_names_override
        and new.alternative_name_entries_override is not distinct from old.alternative_name_entries_override)) then
    new.alternative_name_entries_override := music_catalog_private.alias_entries(new.alternative_names_override, new.name);
  end if;
  if new.alternative_name_entries_override is not null then
    new.alternative_names_override := music_catalog_private.name_entry_values(new.alternative_name_entries_override, new.name);
  end if;
  if new.artist_id is null or new.verified_at is null then return new; end if;

  select * into artist from public.music_catalog_artists where id = new.artist_id for update;
  if new.alternative_name_entries_override is not null then
    if (artist.names_edited_at is null and artist.edited_at is null) or
        (tg_op = 'UPDATE' and old.artist_id = new.artist_id and old.verified_at is not null) then
      edited := clock_timestamp();
      entries := music_catalog_private.normalize_name_entries(new.alternative_name_entries_override, artist.name, true);
      update public.music_catalog_artists set alternative_name_entries = entries,
        alternative_names = music_catalog_private.name_entry_values(entries, artist.name),
        names_edited_at = edited, edited_at = edited where id = artist.id;
    end if;
    new.alternative_names_override := null;
    new.alternative_name_entries_override := null;
  elsif artist.names_edited_at is null and artist.edited_at is null then
    entries := music_catalog_private.normalize_name_entries(
      coalesce(artist.alternative_name_entries, music_catalog_private.alias_entries(artist.alternative_names, artist.name), '[]')
        || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('value', new.name,
          'type', coalesce(new.name_type, 'alias'), 'language', new.name_language)))
        || coalesce(new.alternative_name_entries, '[]'), artist.name, true);
    update public.music_catalog_artists set alternative_name_entries = entries,
      alternative_names = music_catalog_private.name_entry_values(entries, artist.name)
    where id = artist.id and alternative_name_entries is distinct from entries;
  end if;
  return new;
end;
$$;

drop trigger share_linked_artist_names on public.music_catalog_artist_channels;
create trigger share_linked_artist_names
before insert or update of artist_id, name, verified_at, alternative_names, alternative_names_override,
  alternative_name_entries, alternative_name_entries_override, name_language, name_type
on public.music_catalog_artist_channels
for each row execute function music_catalog_private.share_linked_artist_names();

create function music_catalog_private.publish_artist_entries(
  channel text, lang text, kind text, entries jsonb
) returns void language plpgsql security invoker set search_path = '' as $$
declare
  linked uuid;
begin
  if lang is null and kind is null and entries is null then return; end if;
  update public.music_catalog_artist_channels c set
    name_language = coalesce(lang, c.name_language), name_type = coalesce(kind, c.name_type),
    alternative_name_entries = case when entries is not null then
      music_catalog_private.normalize_name_entries(entries || coalesce(c.alternative_name_entries, '[]'), c.name, true)
      else c.alternative_name_entries end
  where c.youtube_id = channel and c.edited_at is null and c.verified_at is not null
  returning artist_id into linked;

  update public.music_catalog_artists set
    name_language = coalesce(lang, name_language), name_type = coalesce(kind, name_type)
  where id = linked and edited_at is null and names_edited_at is null and (lang is not null or kind is not null);
end;
$$;

-- Keep the old positional signatures. Only the extended signature has named
-- parameters for PostgREST. PostgreSQL prefers text to varchar for legacy calls
-- with untyped literals, avoiding overlapping default-argument signatures.
alter function public.publish_client_catalog_artist(text, text, uuid, text[]) set schema music_catalog_private;
drop function public.publish_client_catalog_artist(text, text, uuid, text[], jsonb);

create function public.publish_client_catalog_artist(
  p_youtube_id text, p_name varchar, p_musicbrainz_id uuid, p_alternative_names text[],
  p_musicbrainz_aliases jsonb default null, p_name_language text default null,
  p_name_type text default null, p_alternative_name_entries jsonb default null
) returns void language plpgsql security invoker set search_path = '' as $$
begin
  perform music_catalog_private.publish_client_catalog_artist(p_youtube_id, p_name, p_musicbrainz_id, p_alternative_names);
  perform music_catalog_private.publish_artist_entries(p_youtube_id, p_name_language, p_name_type, p_alternative_name_entries);
  update public.music_catalog_artists artist set musicbrainz_aliases = p_musicbrainz_aliases
    from public.music_catalog_artist_channels channel
    where channel.youtube_id = p_youtube_id and channel.verified_at is not null
      and artist.id = channel.artist_id and artist.musicbrainz_id = p_musicbrainz_id
      and p_musicbrainz_aliases is not null and artist.musicbrainz_aliases is distinct from p_musicbrainz_aliases;
end;
$$;

create function public.publish_client_catalog_artist(text, text, uuid, text[])
returns void language sql security invoker set search_path = '' as $$
  select music_catalog_private.publish_client_catalog_artist($1, $2, $3, $4);
$$;

create function public.publish_client_catalog_artist(text, text, uuid, text[], jsonb)
returns void language sql security invoker set search_path = '' as $$
  select public.publish_client_catalog_artist($1, $2, $3, $4, $5, null, null, null);
$$;

alter function public.publish_client_catalog_video(text, timestamptz, jsonb, jsonb, jsonb, integer)
  rename to publish_client_catalog_video_with_aliases;
alter function public.publish_client_catalog_video_with_aliases(text, timestamptz, jsonb, jsonb, jsonb, integer)
  set schema music_catalog_private;

create function public.publish_client_catalog_video(
  p_youtube_id text, p_base_verified_at timestamptz, p_metadata jsonb,
  p_artists jsonb, p_channel_checks jsonb, p_channel_check_version integer
) returns text language plpgsql security invoker set search_path = '' as $$
declare
  result text;
  artist jsonb;
  entries jsonb;
begin
  result := music_catalog_private.publish_client_catalog_video_with_aliases(
    p_youtube_id, p_base_verified_at, p_metadata, p_artists, p_channel_checks, p_channel_check_version
  );
  if result <> 'accepted' then return result; end if;

  select music_catalog_private.normalize_name_entries(
    coalesce(p_metadata->'alternativeTitleEntries', '[]') || coalesce(s.alternative_title_entries, '[]')
      || coalesce(music_catalog_private.alias_entries(s.alternative_titles, s.title), '[]'), s.title, false)
  into entries from public.music_catalog_songs s
  where s.youtube_id = p_youtube_id and s.edited_at is null
    and (p_metadata ? 'alternativeTitleEntries' or s.alternative_titles is not null);

  update public.music_catalog_songs set
    title_language = coalesce(p_metadata->>'titleLanguage', title_language),
    title_type = coalesce(p_metadata->>'titleType', title_type),
    alternative_title_entries = coalesce(entries, alternative_title_entries),
    alternative_titles = case when entries is null then alternative_titles
      else music_catalog_private.name_entry_values(entries, title) end
  where youtube_id = p_youtube_id and edited_at is null and metadata_version = (p_metadata->>'metadataVersion')::integer;

  -- Recheck credit membership: the delegated publisher may skip unrelated
  -- client artists on an already curated song or a rejected channel lookup.
  for artist in
    select entry from jsonb_array_elements(p_artists) entry
    where exists (
      select from public.music_catalog_song_credits c
      left join public.music_catalog_artists a on a.id = c.artist_id
      where c.youtube_id = p_youtube_id and c.channel_id = entry->>'youtubeId'
        and (entry->>'artistMbid' is null or a.musicbrainz_id = (entry->>'artistMbid')::uuid)
    )
    union all
    select entry->'channel' from jsonb_array_elements(p_channel_checks) entry
    where exists (
      select from public.music_catalog_song_credits c
      join public.music_catalog_artists a on a.id = c.artist_id
      join public.music_catalog_artist_channels ch on ch.artist_id = a.id
      where c.youtube_id = p_youtube_id and a.musicbrainz_id = (entry->>'artistMbid')::uuid
        and ch.youtube_id = entry->'channel'->>'youtubeId'
    )
  loop
    perform music_catalog_private.publish_artist_entries(artist->>'youtubeId', artist->>'nameLanguage',
      artist->>'nameType', artist->'alternativeNameEntries');
  end loop;
  return result;
end;
$$;

-- Both submission RPCs take the same per-account transaction lock before counting.
create function music_catalog_private.correction_limit_reached(actor uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select (select count(*) from music_catalog_private.corrections
          where submitted_by = actor and created_at >= now() - interval '1 hour')
       + (select count(*) from music_catalog_private.artist_corrections
          where submitted_by = actor and created_at >= now() - interval '1 hour') >= 20;
$$;

-- Normalize proposals before comparing them, including those from legacy clients.
create function music_catalog_private.with_name_entries(data jsonb, canonical text, artist boolean)
returns jsonb language plpgsql immutable security invoker set search_path = '' as $$
declare
  structured text := case when artist then 'alternativeNameEntries' else 'alternativeTitleEntries' end;
  plain text := case when artist then 'alternativeNames' else 'alternativeTitles' end;
  entries jsonb;
begin
  if data ? structured then
    entries := music_catalog_private.normalize_name_entries(data->structured, canonical, artist);
  elsif data ? plain then
    entries := music_catalog_private.alias_entries(array(select jsonb_array_elements_text(data->plain)), canonical);
  else
    return data;
  end if;
  return data || jsonb_build_object(structured, entries, plain, music_catalog_private.name_entry_values(entries, canonical));
end;
$$;

create or replace function music_catalog_private.song_snapshot(p_youtube_id text) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'title', s.title, 'recordingMbid', s.recording_mbid, 'editedAt', s.edited_at, 'titleMetadata', s.title_metadata,
    'titleLanguage', s.title_language, 'titleType', s.title_type,
    'alternativeTitleEntries', coalesce(s.alternative_title_entries_override, s.alternative_title_entries),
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

-- The billing-aware reviewer already preserves the latest recording for edits
-- that leave the title, recording ID and credit identities unchanged.
alter function music_catalog_private.review_correction(uuid, uuid, boolean) rename to review_song_credits;

create function music_catalog_private.review_correction(p_id uuid, p_reviewer uuid, p_approve boolean)
returns text language plpgsql security invoker set search_path = '' as $$
declare
  result text;
  proposal jsonb;
  video text;
begin
  result := music_catalog_private.review_song_credits(p_id, p_reviewer, p_approve);
  if result <> 'published' then return result; end if;
  select youtube_id, music_catalog_private.with_name_entries(proposed_data, proposed_data->>'title', false)
    into video, proposal from music_catalog_private.corrections where id = p_id;
  update public.music_catalog_songs set
    title_language = case when proposal ? 'titleLanguage' then proposal->>'titleLanguage' else title_language end,
    title_type = case when proposal ? 'titleType' then proposal->>'titleType' else title_type end,
    alternative_title_entries_override = coalesce(proposal->'alternativeTitleEntries', alternative_title_entries_override),
    alternative_titles_override = case when proposal ? 'alternativeTitleEntries'
      then music_catalog_private.name_entry_values(proposal->'alternativeTitleEntries', title)
      else alternative_titles_override end
  where youtube_id = video;
  return result;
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
  if not p_admin and music_catalog_private.correction_limit_reached(p_actor) then
    return jsonb_build_object('status', 'rate_limited');
  end if;
  if not (p_proposed ? 'recordingMbid') and prior->>'recordingMbid' is not null then
    p_proposed := p_proposed || jsonb_build_object('recordingMbid', prior->'recordingMbid');
  end if;
  p_proposed := music_catalog_private.with_name_entries(p_proposed, p_proposed->>'title', false);
  if exists (select from music_catalog_private.corrections where youtube_id = p_video
    and submitted_by = p_actor and state = 'pending' and proposed_data = p_proposed) then
    return jsonb_build_object('status', 'pending');
  end if;
  if prior is not null and prior->>'title' = p_proposed->>'title'
    and prior->>'recordingMbid' is not distinct from p_proposed->>'recordingMbid'
    and prior->'credits' = music_catalog_private.with_existing_credit_roles(p_proposed->'credits', prior->'credits')
    and (not (p_proposed ? 'titleLanguage') or prior->>'titleLanguage' is not distinct from p_proposed->>'titleLanguage')
    and (not (p_proposed ? 'titleType') or prior->>'titleType' is not distinct from p_proposed->>'titleType')
    and (not (p_proposed ? 'alternativeTitleEntries')
      or prior->'alternativeTitleEntries' is not distinct from p_proposed->'alternativeTitleEntries')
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

create function music_catalog_private.artist_snapshot(p_artist uuid, p_channel text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'artistId', a.id, 'channelId', c.youtube_id, 'name', coalesce(a.name, c.name),
    'nameLanguage', case when a.id is null then c.name_language else a.name_language end,
    'nameType', case when a.id is null then c.name_type else a.name_type end,
    'alternativeNames', case when a.id is null then
      music_catalog_private.catalog_aliases(coalesce(c.alternative_names_override, c.alternative_names), c.name)
      else music_catalog_private.catalog_aliases(a.alternative_names, a.name) end,
    'alternativeNameEntries', case when a.id is null then
      coalesce(c.alternative_name_entries_override, c.alternative_name_entries) else a.alternative_name_entries end,
    'musicbrainzId', a.musicbrainz_id, 'editedAt', coalesce(a.edited_at, c.edited_at)
  )
  from (select 1) target
  left join public.music_catalog_artist_channels c on c.youtube_id = p_channel
    and (p_artist is null or c.artist_id = p_artist)
  left join public.music_catalog_artists a on a.id = coalesce(p_artist, c.artist_id)
  where a.id is not null or (p_artist is null and c.youtube_id is not null);
$$;

-- Lock channels first, in a consistent order, then their shared identity. A
-- proposed channel may not have a row yet, so row locks alone are insufficient.
create function music_catalog_private.lock_artist_edit(p_artist uuid, p_channel text, data jsonb)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  channel text;
  identity_id uuid;
begin
  for channel in select distinct id from unnest(array[p_channel, data->>'channelId']) id
    where id is not null order by id
  loop
    perform pg_advisory_xact_lock(hashtextextended('catalog_artist:' || channel, 0));
  end loop;
  if data->>'musicbrainzId' is not null then
    perform pg_advisory_xact_lock(hashtextextended('catalog_mbid:' || (data->>'musicbrainzId'), 0));
  end if;
  for identity_id in
    select id from public.music_catalog_artists where id = p_artist
      or musicbrainz_id = (data->>'musicbrainzId')::uuid
      or id in (select artist_id from public.music_catalog_artist_channels
        where youtube_id in (p_channel, data->>'channelId'))
    order by id
  loop
    perform pg_advisory_xact_lock(hashtextextended('catalog_artist:' || identity_id, 0));
  end loop;
end;
$$;

-- Channel administration edits the channel label independently. Reviewed
-- artist edits and save-artist-aliases also edit the shared artist identity.
create function music_catalog_private.apply_artist_edit(
  p_artist uuid, p_channel text, data jsonb, channel_only boolean
) returns text language plpgsql security invoker set search_path = '' as $$
declare
  channel text := coalesce(data->>'channelId', p_channel);
  target uuid := p_artist;
  linked uuid;
  channel_edit timestamptz;
  requested uuid := (data->>'musicbrainzId')::uuid;
  owner_id uuid;
  label text := data->>'name';
  entries jsonb;
  edited timestamptz := clock_timestamp();
begin
  select artist_id, edited_at into linked, channel_edit
  from public.music_catalog_artist_channels where youtube_id = channel;
  if channel_only and not found then return 'missing'; end if;
  if not channel_only and linked is not null and linked is distinct from target then return 'conflict'; end if;
  -- The base revision covers the original target only. Never replace a
  -- separately curated channel just because its ID was proposed as a link.
  if not channel_only and channel_edit is not null and
    (channel is distinct from p_channel or linked is distinct from target) then return 'conflict'; end if;
  if channel_only then target := linked; end if;
  if channel is not null and data ? 'musicbrainzId' and requested is null then
    -- Removing a channel link must not erase the MusicBrainz identity of other channels.
    target := null;
  elsif requested is not null then
    select id into owner_id from public.music_catalog_artists where musicbrainz_id = requested;
    if channel_only then target := owner_id; end if;
    if target is not null and owner_id is not null and target <> owner_id then return 'conflict'; end if;
    if target is null then
      insert into public.music_catalog_artists (musicbrainz_id, name) values (requested, label)
      on conflict (musicbrainz_id) do nothing;
      select id into target from public.music_catalog_artists where musicbrainz_id = requested;
      if not channel_only and exists (select from public.music_catalog_artists
        where id = target and edited_at is not null) then return 'conflict'; end if;
    end if;
  end if;

  if target is not null and not channel_only then
    select coalesce(label, a.name) into label from public.music_catalog_artists a where a.id = target;
    if not found then return 'missing'; end if;
    data := music_catalog_private.with_name_entries(data, label, true);
    entries := data->'alternativeNameEntries';
    update public.music_catalog_artists a set name = label,
      name_language = case when data ? 'nameLanguage' then data->>'nameLanguage' else a.name_language end,
      name_type = case when data ? 'nameType' then data->>'nameType' else a.name_type end,
      alternative_name_entries = coalesce(entries, a.alternative_name_entries),
      alternative_names = case when entries is not null then music_catalog_private.name_entry_values(entries, label)
        else a.alternative_names end,
      musicbrainz_id = case when data ? 'musicbrainzId' then requested else a.musicbrainz_id end,
      musicbrainz_aliases = case when not (data ? 'musicbrainzId') or requested is not distinct from a.musicbrainz_id
        then a.musicbrainz_aliases end,
      names_edited_at = edited, edited_at = edited
    where a.id = target;
  end if;

  if channel is not null then
    if data ? 'channelId' and data->>'channelId' is null then target := null; end if;
    if target is null or channel_only then
      entries := music_catalog_private.with_name_entries(data, label, true)->'alternativeNameEntries';
    else
      -- The shared artist has already been updated above.
      entries := null;
    end if;
    insert into public.music_catalog_artist_channels as c
      (youtube_id, artist_id, name, checked_at, verified_at, edited_at)
    values (channel, target, label, edited, edited, edited)
    on conflict (youtube_id) do update set artist_id = excluded.artist_id,
      name = excluded.name, checked_at = edited, verified_at = edited, edited_at = edited;

    update public.music_catalog_artist_channels c set
      name_language = case when data ? 'nameLanguage' then data->>'nameLanguage' else c.name_language end,
      name_type = case when data ? 'nameType' then data->>'nameType' else c.name_type end,
      alternative_name_entries_override = coalesce(entries, c.alternative_name_entries_override),
      alternative_names_override = case when entries is not null then music_catalog_private.name_entry_values(entries, label)
        else c.alternative_names_override end
    where c.youtube_id = channel;
  end if;
  return 'updated';
exception when unique_violation then
  -- A concurrent publisher claimed the MusicBrainz ID. Roll back this entire edit.
  return 'conflict';
end;
$$;

create function music_catalog_private.review_artist_correction(p_id uuid, p_reviewer uuid, p_approve boolean)
returns text language plpgsql security invoker set search_path = '' as $$
declare
  item music_catalog_private.artist_corrections%rowtype;
  prior jsonb;
  result text;
begin
  select * into item from music_catalog_private.artist_corrections where id = p_id;
  if not found then return 'missing'; end if;
  perform music_catalog_private.lock_artist_edit(item.artist_id, item.channel_id, item.proposed_data);
  select * into item from music_catalog_private.artist_corrections where id = p_id for update;
  if item.state <> 'pending' then return 'already_reviewed'; end if;
  if not p_approve then
    update music_catalog_private.artist_corrections set state = 'rejected', reviewed_by = p_reviewer,
      reviewed_at = now() where id = p_id;
    return 'rejected';
  end if;

  prior := music_catalog_private.artist_snapshot(item.artist_id, item.channel_id);
  if (prior->>'editedAt')::timestamptz is distinct from item.base_edited_at
    or prior->>'artistId' is distinct from item.before_data->>'artistId'
    or (item.before_data ? 'channelId' and prior->>'channelId' is distinct from item.before_data->>'channelId')
  then return 'conflict'; end if;
  result := music_catalog_private.apply_artist_edit(item.artist_id, item.channel_id, item.proposed_data, false);
  if result <> 'updated' then return result; end if;
  update music_catalog_private.artist_corrections set state = 'published', reviewed_by = p_reviewer,
    reviewed_at = now() where id = p_id;
  return 'published';
end;
$$;

create function public.catalog_submit_artist_correction(
  p_actor uuid, p_artist uuid, p_channel text, p_base timestamptz, p_proposed jsonb, p_admin boolean
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  prior jsonb;
  correction_id uuid;
  result text := 'pending';
begin
  perform pg_advisory_xact_lock(hashtextextended('catalog_corrections_user:' || p_actor, 0));
  perform music_catalog_private.lock_artist_edit(p_artist, p_channel, p_proposed);
  prior := music_catalog_private.artist_snapshot(p_artist, p_channel);
  if prior is null and (p_artist is not null or p_channel is null) then
    return jsonb_build_object('status', 'missing');
  end if;
  if (prior->>'editedAt')::timestamptz is distinct from p_base then
    return jsonb_build_object('status', 'conflict');
  end if;
  if not p_admin and music_catalog_private.correction_limit_reached(p_actor) then
    return jsonb_build_object('status', 'rate_limited');
  end if;
  p_artist := (prior->>'artistId')::uuid;
  p_proposed := music_catalog_private.with_name_entries(p_proposed, p_proposed->>'name', true);
  if exists (select from music_catalog_private.artist_corrections
    where artist_id is not distinct from p_artist and channel_id is not distinct from p_channel
      and submitted_by = p_actor and state = 'pending' and proposed_data = p_proposed) then
    return jsonb_build_object('status', 'pending');
  end if;
  if prior is not null and prior = (prior || (p_proposed - 'reason'))
    and (p_channel is null or prior->>'channelId' = p_channel) then
    return jsonb_build_object('status', 'unchanged');
  end if;
  insert into music_catalog_private.artist_corrections
    (artist_id, channel_id, submitted_by, base_edited_at, before_data, proposed_data)
  values (p_artist, p_channel, p_actor, p_base, coalesce(prior, jsonb_build_object('name', p_proposed->>'name')), p_proposed)
  returning id into correction_id;
  if p_admin or public.catalog_is_trusted_user(p_actor) then
    result := music_catalog_private.review_artist_correction(correction_id, p_actor, true);
    if result <> 'published' then
      -- A failed immediate save should not leave a pending proposal that
      -- turns the next retry into a misleading duplicate success.
      delete from music_catalog_private.artist_corrections where id = correction_id;
      return jsonb_build_object('status', result);
    end if;
  end if;
  return jsonb_build_object('status', result, 'id', correction_id);
end;
$$;

create or replace function public.catalog_admin_update(p_actor uuid, p_action text, p_data jsonb)
returns text language plpgsql security invoker set search_path = '' as $$
declare
  artist uuid;
  channel text := p_data->>'channelId';
begin
  if p_action in ('approve-artist','reject-artist') then
    return music_catalog_private.review_artist_correction((p_data->>'id')::uuid, p_actor, p_action = 'approve-artist');
  elsif p_action in ('save-artist','save-artist-aliases') then
    artist := (p_data->>'id')::uuid;
    perform music_catalog_private.lock_artist_edit(artist, channel, p_data);
    return music_catalog_private.apply_artist_edit(artist, channel, p_data, p_action = 'save-artist');
  elsif p_action = 'clear-artist' then
    perform music_catalog_private.lock_artist_edit(null, channel, p_data);
    update music_catalog_private.artist_corrections set state = 'rejected', reviewed_at = now(), reviewed_by = p_actor
    where (channel_id = channel or proposed_data->>'channelId' = channel) and state = 'pending';
  end if;
  return music_catalog_private.catalog_admin_update(p_actor, p_action, p_data);
end;
$$;

alter function public.catalog_admin_list(text, text, integer) rename to catalog_admin_list_shared_names;
alter function public.catalog_admin_list_shared_names(text, text, integer) set schema music_catalog_private;

create function public.catalog_admin_list(p_section text, p_query text, p_offset integer)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  needle text := lower(coalesce(p_query, ''));
  result jsonb;
begin
  if p_section = 'corrections' then
    with history as (
      select 'song' as kind, c.id, c.youtube_id as video_id, null::uuid as artist_id, null::text as channel_id,
        c.before_data, c.proposed_data, c.state, c.created_at, c.submitted_by
      from music_catalog_private.corrections c
      union all
      select 'artist', ac.id, null, ac.artist_id, ac.channel_id,
        ac.before_data, ac.proposed_data, ac.state, ac.created_at, ac.submitted_by
      from music_catalog_private.artist_corrections ac
    ), page as (
      select h.*, u.email from history h left join music_catalog_private.confirmed_users() u on u.id = h.submitted_by
      where strpos(lower(concat_ws(' ', h.id, h.state, h.video_id, h.artist_id, h.channel_id, h.submitted_by, u.email,
        h.before_data->>'title', h.proposed_data->>'title', h.before_data->>'name', h.proposed_data->>'name',
        h.before_data->>'alternativeTitles', h.proposed_data->>'alternativeTitles', h.before_data->>'alternativeNames',
        h.proposed_data->>'alternativeNames', h.proposed_data->>'channelId', h.proposed_data->>'musicbrainzId',
        h.proposed_data->>'reason')), needle) > 0
      order by (h.state = 'pending') desc, h.created_at desc, h.id limit 31 offset greatest(0, p_offset)
    )
    select jsonb_agg(jsonb_build_object(
      'kind', kind, 'id', id, 'state', state, 'before', before_data, 'proposed', proposed_data,
      'createdAt', created_at, 'submittedBy', email
    ) || case when kind = 'song' then jsonb_build_object('videoId', video_id)
         else jsonb_build_object('artistId', artist_id, 'channelId', channel_id) end
      order by (state = 'pending') desc, created_at desc, id) into result from page;
  elsif p_section = 'users' then
    select jsonb_agg(to_jsonb(row_data)) into result from (
      select u.id, u.email, t.user_id is not null as trusted,
        (select count(*) from music_catalog_private.corrections where submitted_by = u.id)
        + (select count(*) from music_catalog_private.artist_corrections where submitted_by = u.id) as corrections
      from music_catalog_private.confirmed_users() u left join music_catalog_private.trusted_users t on t.user_id = u.id
      where strpos(lower(concat_ws(' ', u.id, u.email)), needle) > 0
      order by (t.user_id is not null) desc, u.email, u.id limit 31 offset greatest(0, p_offset)
    ) row_data;
  else
    return music_catalog_private.catalog_admin_list_shared_names(p_section, p_query, p_offset);
  end if;
  return coalesce(result, '[]'::jsonb);
end;
$$;

create or replace function public.catalog_admin_list_artists(p_query text, p_offset integer)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with matches as (
    select distinct coalesce(a.id::text, c.youtube_id) as id, a.id as artist_id,
      case when a.id is null then c.youtube_id end as unlinked_channel,
      coalesce(a.name, c.name) as name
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
  select coalesce(jsonb_agg((music_catalog_private.artist_snapshot(page.artist_id, page.unlinked_channel) - 'channelId')
    || jsonb_build_object(
    'id', page.id,
    'musicbrainzAliases', (select a.musicbrainz_aliases from public.music_catalog_artists a where a.id = page.artist_id),
    'channels', coalesce((
      select jsonb_agg(jsonb_build_object(
        'channelId', c.youtube_id,
        'name', c.name, 'nameLanguage', c.name_language, 'nameType', c.name_type,
        'editedAt', c.edited_at,
        'alternativeNameEntries', coalesce(c.alternative_name_entries_override, c.alternative_name_entries),
        'alternativeNames', case when page.artist_id is null then music_catalog_private.catalog_aliases(
          coalesce(c.alternative_names_override, c.alternative_names), c.name) else '{}'::text[] end
      ) order by c.name, c.youtube_id)
      from public.music_catalog_artist_channels c
      where c.artist_id = page.artist_id or c.youtube_id = page.unlinked_channel
    ), '[]'::jsonb)
  ) order by page.name, page.id), '[]'::jsonb)
  from page;
$$;

revoke all on function
  music_catalog_private.valid_catalog_language(text),
  music_catalog_private.valid_name_entries(jsonb, boolean),
  music_catalog_private.normalize_name_entries(jsonb, text, boolean),
  music_catalog_private.name_entry_values(jsonb, text),
  music_catalog_private.alias_entries(text[], text),
  music_catalog_private.share_linked_artist_names(),
  music_catalog_private.publish_artist_entries(text, text, text, jsonb),
  music_catalog_private.publish_client_catalog_artist(text, text, uuid, text[]),
  music_catalog_private.publish_client_catalog_video_with_aliases(text, timestamptz, jsonb, jsonb, jsonb, integer),
  public.publish_client_catalog_artist(text, text, uuid, text[]),
  public.publish_client_catalog_artist(text, text, uuid, text[], jsonb),
  public.publish_client_catalog_artist(text, varchar, uuid, text[], jsonb, text, text, jsonb),
  public.publish_client_catalog_video(text, timestamptz, jsonb, jsonb, jsonb, integer),
  music_catalog_private.correction_limit_reached(uuid),
  music_catalog_private.with_name_entries(jsonb, text, boolean),
  music_catalog_private.song_snapshot(text),
  music_catalog_private.review_song_credits(uuid, uuid, boolean),
  music_catalog_private.review_correction(uuid, uuid, boolean),
  public.catalog_submit_correction(uuid, text, timestamptz, jsonb, text, boolean),
  music_catalog_private.artist_snapshot(uuid, text),
  music_catalog_private.lock_artist_edit(uuid, text, jsonb),
  music_catalog_private.apply_artist_edit(uuid, text, jsonb, boolean),
  music_catalog_private.review_artist_correction(uuid, uuid, boolean),
  public.catalog_submit_artist_correction(uuid, uuid, text, timestamptz, jsonb, boolean),
  public.catalog_admin_update(uuid, text, jsonb),
  music_catalog_private.catalog_admin_list_shared_names(text, text, integer),
  public.catalog_admin_list(text, text, integer),
  public.catalog_admin_list_artists(text, integer)
  from public, anon, authenticated;
grant execute on function
  music_catalog_private.valid_catalog_language(text),
  music_catalog_private.valid_name_entries(jsonb, boolean),
  music_catalog_private.normalize_name_entries(jsonb, text, boolean),
  music_catalog_private.name_entry_values(jsonb, text),
  music_catalog_private.alias_entries(text[], text),
  music_catalog_private.share_linked_artist_names(),
  music_catalog_private.publish_artist_entries(text, text, text, jsonb),
  music_catalog_private.publish_client_catalog_artist(text, text, uuid, text[]),
  music_catalog_private.publish_client_catalog_video_with_aliases(text, timestamptz, jsonb, jsonb, jsonb, integer),
  public.publish_client_catalog_artist(text, text, uuid, text[]),
  public.publish_client_catalog_artist(text, text, uuid, text[], jsonb),
  public.publish_client_catalog_artist(text, varchar, uuid, text[], jsonb, text, text, jsonb),
  public.publish_client_catalog_video(text, timestamptz, jsonb, jsonb, jsonb, integer),
  music_catalog_private.correction_limit_reached(uuid),
  music_catalog_private.with_name_entries(jsonb, text, boolean),
  music_catalog_private.song_snapshot(text),
  music_catalog_private.review_song_credits(uuid, uuid, boolean),
  music_catalog_private.review_correction(uuid, uuid, boolean),
  public.catalog_submit_correction(uuid, text, timestamptz, jsonb, text, boolean),
  music_catalog_private.artist_snapshot(uuid, text),
  music_catalog_private.lock_artist_edit(uuid, text, jsonb),
  music_catalog_private.apply_artist_edit(uuid, text, jsonb, boolean),
  music_catalog_private.review_artist_correction(uuid, uuid, boolean),
  public.catalog_submit_artist_correction(uuid, uuid, text, timestamptz, jsonb, boolean),
  public.catalog_admin_update(uuid, text, jsonb),
  music_catalog_private.catalog_admin_list_shared_names(text, text, integer),
  public.catalog_admin_list(text, text, integer),
  public.catalog_admin_list_artists(text, integer)
  to service_role;
