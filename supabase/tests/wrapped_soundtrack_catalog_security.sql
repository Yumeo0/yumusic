begin;

create function pg_temp.assert_catalog(ok boolean, message text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception '%', message; end if; end $$;

select pg_temp.assert_catalog(not has_table_privilege('anon', 'public.music_catalog_songs', 'insert'), 'anonymous insert access');
select pg_temp.assert_catalog(not has_table_privilege('authenticated', 'public.music_catalog_highlights', 'update'), 'highlight update access');
select pg_temp.assert_catalog(not has_table_privilege('authenticated', 'public.music_catalog_songs', 'delete'), 'song delete access');

set local role authenticated;
select set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);

insert into public.music_catalog_artists (id, name, youtube_id)
values ('d0bd0a5b-1a9d-4c51-8dec-c8e60b4b10b3', 'Fixture artist', 'UC0123456789012345678901');
insert into public.music_catalog_songs (youtube_id, title, artist_credit)
values ('CATALOG0001', 'Fixture song', 'Fixture artist');
insert into public.music_catalog_highlights (youtube_id, analyzer, duration_ms, start_ms, end_ms, label)
values ('CATALOG0001', 'harmonix-fold0-v1', 140000, 25000, 54000, 'chorus');
insert into public.music_catalog_highlights (youtube_id, analyzer, duration_ms, start_ms, end_ms, label)
values ('CATALOG0001', 'harmonix-fold0-v1', 140000, 30000, 54000, 'chorus')
on conflict (youtube_id, analyzer) do nothing;

update public.music_catalog_songs
set artist_id = 'd0bd0a5b-1a9d-4c51-8dec-c8e60b4b10b3', recording_mbid = '657d208d-0c1a-456b-97fd-d42239da7400'
where youtube_id = 'CATALOG0001';
update public.music_catalog_artists
set musicbrainz_id = 'aa0e6aad-4966-4f3f-9581-deca30219636', youtube_id = 'UC0123456789012345678902'
where id = 'd0bd0a5b-1a9d-4c51-8dec-c8e60b4b10b3';
update public.music_catalog_songs
set artist_id = null, recording_mbid = '2927bdca-ab88-4892-ab41-a452a9b12de4'
where youtube_id = 'CATALOG0001';

do $$ begin
  begin
    insert into public.music_catalog_highlights (youtube_id, analyzer, duration_ms, start_ms, end_ms, label)
    values ('CATALOG0001', 'bad-timing', 100000, 99000, 105000, 'chorus');
    raise exception 'out-of-range timing accepted';
  exception when check_violation then null;
  end;
end $$;

select set_config('request.jwt.claims', '{"is_anonymous":true}', true);
do $$ begin
  begin
    insert into public.music_catalog_songs (youtube_id, title, artist_credit)
    values ('CATALOG0002', 'Anonymous fixture', 'Fixture artist');
    raise exception 'anonymous signed-in account contributed a song';
  exception when insufficient_privilege then null;
  end;
end $$;

reset role;
set local role anon;
select pg_temp.assert_catalog((
  select h.start_ms = 25000 and h.label = 'chorus'
    and s.recording_mbid = '657d208d-0c1a-456b-97fd-d42239da7400'
    and a.musicbrainz_id = 'aa0e6aad-4966-4f3f-9581-deca30219636'
    and a.youtube_id = 'UC0123456789012345678901'
  from public.music_catalog_songs s
  join public.music_catalog_artists a on a.id = s.artist_id
  join public.music_catalog_highlights h on h.youtube_id = s.youtube_id
  where s.youtube_id = 'CATALOG0001'
), 'public lookup, identifier enrichment, or immutable retry failed');

reset role;
select 'PASS: public reads, authenticated submissions, and immutable timings' as result;
rollback;
