begin;

create function pg_temp.assert_snapshot(ok boolean, message text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception '%', message; end if; end $$;

select pg_temp.assert_snapshot(not has_function_privilege('authenticated',
  'public.publish_client_catalog_video(text,timestamptz,jsonb,jsonb,jsonb,integer)', 'execute'), 'client can bypass publication validation');

set local role service_role;
select pg_temp.assert_snapshot(public.publish_client_catalog_video(
  'CLIENT00001', null,
  '{"title":"Published song","metadataVersion":3,"upload":false,"recordingChecked":true,"recordingStatus":"no_match","credits":[{"name":"Fixture artist","artistMbid":"31000000-0000-4000-8000-000000000001","role":"primary"}]}',
  '[]',
  '[{"artistMbid":"31000000-0000-4000-8000-000000000001","channel":{"youtubeId":"UC0123456789012345678910","name":"Fixture artist","alternativeNames":["Alias"]}}]',1
) = 'accepted', 'client snapshot was not published');

select pg_temp.assert_snapshot(public.publish_client_catalog_video(
  'CLIENT00001', null,
  '{"title":"Stale song","metadataVersion":3,"upload":false,"recordingChecked":true,"credits":[{"name":"Stale artist"}]}',
  '[]', '[]', 1
) = 'cached', 'stale client data replaced a published snapshot');

update public.music_catalog_songs set edited_at = now() where youtube_id = 'CLIENT00001';
select public.publish_client_catalog_video(
  'CLIENT00001', (select verified_at from public.music_catalog_songs where youtube_id = 'CLIENT00001'),
  '{"title":"Replace curated song","metadataVersion":3,"upload":false,"recordingChecked":true,"credits":[{"name":"Automatic artist"}]}',
  '[]', '[]', 1
);

select public.catalog_admin_update('20000000-0000-4000-8000-000000000001','save-artist',
  '{"channelId":"UC0123456789012345678910","name":"Curated name","musicbrainzId":"31000000-0000-4000-8000-000000000001"}');
select public.publish_client_catalog_artist('UC0123456789012345678910', 'Automatic name', null, '{}');

reset role;
set local role anon;
select pg_temp.assert_snapshot((select title = 'Published song' and recording_status = 'no_match'
  and edited_at is not null
  from public.music_catalog_songs where youtube_id = 'CLIENT00001'), 'public song snapshot is missing');
select pg_temp.assert_snapshot((select channel.name = 'Curated name' and artist.youtube_check_version = 1
  from public.music_catalog_artist_channels channel
  join public.music_catalog_artists artist on artist.id = channel.artist_id
  where channel.youtube_id = 'UC0123456789012345678910'), 'channel link or manual correction was lost');

reset role;
select 'PASS: client snapshot publication, stale-write protection, public reads, and curated artists' as result;
rollback;
