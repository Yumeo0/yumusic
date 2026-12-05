begin;

create function pg_temp.assert_channel(ok boolean, message text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception '%', message; end if; end $$;

set local role service_role;
insert into public.music_catalog_artists (musicbrainz_id, name) values
  ('31000000-0000-4000-8000-000000000001','Artist with channel'),
  ('31000000-0000-4000-8000-000000000002','Artist without channel');

select pg_temp.assert_channel(public.claim_music_catalog_job('musicbrainz_artist','31000000-0000-4000-8000-000000000001') is not null,
  'an artist lookup could not acquire its lease');
select pg_temp.assert_channel(public.claim_music_catalog_job('musicbrainz_artist','31000000-0000-4000-8000-000000000001') is null,
  'the same artist lookup was started twice');

select public.save_music_catalog_musicbrainz_channel(
  '31000000-0000-4000-8000-000000000001','UC0123456789012345678910','Official channel',array['Artist with channel']);
select public.save_music_catalog_musicbrainz_channel(
  '31000000-0000-4000-8000-000000000002',null,null,'{}',1);
select pg_temp.assert_channel((select youtube_checked_at is not null and youtube_check_version = 1 from public.music_catalog_artists
  where musicbrainz_id='31000000-0000-4000-8000-000000000002'), 'a completed lookup with no channel was not cached');

select public.save_music_catalog_musicbrainz_channel(
  '31000000-0000-4000-8000-000000000002','UC0123456789012345678910','Conflicting channel','{}');
select pg_temp.assert_channel((select a.musicbrainz_id='31000000-0000-4000-8000-000000000001'
  and a.youtube_checked_at is not null and c.alternative_names = array['Artist with channel']
  from public.music_catalog_artist_channels c join public.music_catalog_artists a on a.id=c.artist_id
  where c.youtube_id='UC0123456789012345678910'), 'a reverse lookup failed to link the identity or replaced an established link');

select public.catalog_admin_update('20000000-0000-4000-8000-000000000001','save-artist',
  '{"channelId":"UC0123456789012345678910","name":"Admin channel name","musicbrainzId":null}');
select public.save_music_catalog_musicbrainz_channel(
  '31000000-0000-4000-8000-000000000001','UC0123456789012345678910','Official channel','{}');
select pg_temp.assert_channel((select edited_at is not null and artist_id is null and name='Admin channel name'
  from public.music_catalog_artist_channels where youtube_id='UC0123456789012345678910'),
  'a reverse lookup replaced an admin correction');
select pg_temp.assert_channel(not has_function_privilege('authenticated',
  'public.save_music_catalog_musicbrainz_channel(uuid,text,text,text[])','execute'), 'a client can publish channel links directly');
select pg_temp.assert_channel(not has_function_privilege('authenticated',
  'public.save_music_catalog_musicbrainz_channel(uuid,text,text,text[],integer)','execute'), 'a client can publish versioned channel links directly');

reset role;
select 'PASS: reverse artist lookup leases, verified links, negative cache, and admin protection' as result;
rollback;
