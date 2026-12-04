create table public.music_catalog_artists (
  id uuid primary key default gen_random_uuid(),
  youtube_id text unique check (youtube_id ~ '^UC[A-Za-z0-9_-]{22}$'),
  musicbrainz_id uuid unique,
  name text not null check (char_length(btrim(name)) between 1 and 512),
  check (youtube_id is not null or musicbrainz_id is not null)
);

create table public.music_catalog_songs (
  youtube_id text primary key check (youtube_id ~ '^[A-Za-z0-9_-]{11}$'),
  recording_mbid uuid,
  artist_id uuid references public.music_catalog_artists(id),
  title text not null check (char_length(btrim(title)) between 1 and 512),
  artist_credit text not null check (char_length(artist_credit) <= 512)
);

create index music_catalog_songs_recording_mbid_idx
  on public.music_catalog_songs (recording_mbid) where recording_mbid is not null;
create index music_catalog_songs_artist_id_idx
  on public.music_catalog_songs (artist_id) where artist_id is not null;

create table public.music_catalog_highlights (
  youtube_id text not null references public.music_catalog_songs(youtube_id) on delete cascade,
  analyzer text not null check (analyzer ~ '^[a-z0-9-]{1,48}$'),
  duration_ms integer not null check (duration_ms between 1000 and 480000),
  start_ms integer not null,
  end_ms integer not null,
  label text not null check (label in ('chorus', 'verse', 'bridge', 'solo', 'inst', 'start')),
  check (start_ms >= 0 and end_ms <= duration_ms and (
    (label = 'start' and start_ms = 0 and end_ms = duration_ms) or
    (label <> 'start' and end_ms - start_ms >= 8000)
  )),
  primary key (youtube_id, analyzer)
);

alter table public.music_catalog_artists enable row level security;
alter table public.music_catalog_songs enable row level security;
alter table public.music_catalog_highlights enable row level security;

revoke all on public.music_catalog_artists, public.music_catalog_songs, public.music_catalog_highlights
  from public, anon, authenticated;
grant select on public.music_catalog_artists, public.music_catalog_songs, public.music_catalog_highlights
  to anon, authenticated;
grant insert on public.music_catalog_artists, public.music_catalog_songs, public.music_catalog_highlights
  to authenticated;
grant update (youtube_id, musicbrainz_id) on public.music_catalog_artists to authenticated;
grant update (recording_mbid, artist_id) on public.music_catalog_songs to authenticated;

create policy music_catalog_artists_read on public.music_catalog_artists for select to anon, authenticated using (true);
create policy music_catalog_songs_read on public.music_catalog_songs for select to anon, authenticated using (true);
create policy music_catalog_highlights_read on public.music_catalog_highlights for select to anon, authenticated using (true);
create policy music_catalog_artists_insert on public.music_catalog_artists for insert to authenticated
  with check ((select auth.uid()) is not null and (select auth.jwt() ->> 'is_anonymous') is distinct from 'true');
create policy music_catalog_songs_insert on public.music_catalog_songs for insert to authenticated
  with check ((select auth.uid()) is not null and (select auth.jwt() ->> 'is_anonymous') is distinct from 'true');
create policy music_catalog_highlights_insert on public.music_catalog_highlights for insert to authenticated
  with check ((select auth.uid()) is not null and (select auth.jwt() ->> 'is_anonymous') is distinct from 'true');

-- Clients may fill missing identifiers. Existing mappings and highlights are immutable to clients.
create policy music_catalog_artists_enrich on public.music_catalog_artists for update to authenticated
  using ((select auth.uid()) is not null and (select auth.jwt() ->> 'is_anonymous') is distinct from 'true')
  with check ((select auth.uid()) is not null and (select auth.jwt() ->> 'is_anonymous') is distinct from 'true');
create policy music_catalog_songs_enrich on public.music_catalog_songs for update to authenticated
  using ((select auth.uid()) is not null and (select auth.jwt() ->> 'is_anonymous') is distinct from 'true')
  with check ((select auth.uid()) is not null and (select auth.jwt() ->> 'is_anonymous') is distinct from 'true');

create function public.preserve_music_catalog_ids() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  if tg_table_name = 'music_catalog_artists' then
    new.youtube_id := coalesce(old.youtube_id, new.youtube_id);
    new.musicbrainz_id := coalesce(old.musicbrainz_id, new.musicbrainz_id);
  else
    new.recording_mbid := coalesce(old.recording_mbid, new.recording_mbid);
    new.artist_id := coalesce(old.artist_id, new.artist_id);
  end if;
  return new;
end;
$$;
revoke all on function public.preserve_music_catalog_ids() from public, anon, authenticated;

create trigger preserve_music_catalog_artist_ids before update on public.music_catalog_artists
  for each row execute function public.preserve_music_catalog_ids();
create trigger preserve_music_catalog_song_ids before update on public.music_catalog_songs
  for each row execute function public.preserve_music_catalog_ids();
