begin;

create function pg_temp.assert_moderation(ok boolean, message text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception '%', message; end if; end $$;

insert into auth.users (id, email, email_confirmed_at) values
  ('aaaaaaaa-1111-4444-8111-aaaaaaaaaaaa', 'reviewer@example.test', now()),
  ('bbbbbbbb-1111-4444-8111-bbbbbbbbbbbb', 'contributor@example.test', now());

select pg_temp.assert_moderation(not has_function_privilege('authenticated',
  'public.catalog_submit_correction(uuid,text,timestamptz,jsonb,text,boolean)', 'execute'), 'client can impersonate a submitter');
select pg_temp.assert_moderation(not has_function_privilege('authenticated',
  'public.catalog_admin_update(uuid,text,jsonb)', 'execute'), 'client can impersonate an admin');
select pg_temp.assert_moderation(not has_function_privilege('anon',
  'public.catalog_admin_list(text,text,integer)', 'execute'), 'anonymous client can list private data');
select pg_temp.assert_moderation(not has_schema_privilege('authenticated','music_catalog_private','usage'), 'client can read the correction history');

set local role service_role;
select public.publish_music_catalog_video('CORRECT0001',
  '{"title":"Original title","metadataVersion":1,"recordingMbid":"d709ef7c-a513-4aa2-ac07-1817c86fd457","recordingChecked":true,"credits":[{"name":"Original artist"}]}', null, false);

select pg_temp.assert_moderation((public.catalog_submit_correction(
  'bbbbbbbb-1111-4444-8111-bbbbbbbbbbbb', 'CORRECT0001', null,
  '{"title":"Corrected title","reason":"Artist was misread","metadataVersion":1,"recordingMbid":null,"credits":[{"name":"Correct artist"},{"name":"Guest"}]}', null, false
)->>'status') = 'pending', 'ordinary contributor bypassed review');
select pg_temp.assert_moderation((select edited_at is null and title = 'Original title' from public.music_catalog_songs where youtube_id = 'CORRECT0001'), 'pending edit changed the public song');
select pg_temp.assert_moderation((public.catalog_admin_list('corrections', 'misread', 0)->0->'before'->>'title') = 'Original title', 'before data is missing from history');
select pg_temp.assert_moderation((public.catalog_admin_list('users', 'contributor', 0)->0->>'corrections')::integer = 1, 'user history failed');

select pg_temp.assert_moderation(public.catalog_admin_update('aaaaaaaa-1111-4444-8111-aaaaaaaaaaaa', 'approve',
  jsonb_build_object('id', public.catalog_admin_list('corrections', 'CORRECT0001', 0)->0->>'id')) = 'published', 'review could not publish revision');
select pg_temp.assert_moderation((select edited_at is not null and title = 'Corrected title' and recording_mbid is null
  and recording_source = 'manual' from public.music_catalog_songs where youtube_id = 'CORRECT0001'), 'public edited marker or cleared MBID is missing');
select pg_temp.assert_moderation((select array_agg(credited_name order by position) from public.music_catalog_song_credits
  where youtube_id = 'CORRECT0001') = array['Correct artist','Guest'], 'ordered credits not saved');

select public.publish_music_catalog_video('CORRECT0001',
  '{"title":"Automatic overwrite","metadataVersion":2,"recordingChecked":true,"credits":[]}',
  '{"analyzer":"harmonix-fold0-v1","startMs":12000,"endMs":28000,"durationMs":160000,"label":"chorus"}', true);
select pg_temp.assert_moderation((select title = 'Corrected title' from public.music_catalog_songs where youtube_id = 'CORRECT0001'), 'automatic enrichment overwrote manual data');
select pg_temp.assert_moderation(exists(select from public.music_catalog_highlights where youtube_id = 'CORRECT0001'), 'manual edits blocked a timing submission');
select pg_temp.assert_moderation((public.catalog_submit_correction('bbbbbbbb-1111-4444-8111-bbbbbbbbbbbb', 'CORRECT0001', null,
  '{"title":"Stale edit","metadataVersion":1,"credits":[{"name":"Stale artist"}]}', null, false)->>'status') = 'conflict', 'stale edit could overwrite a reviewed correction');

select public.catalog_admin_update('aaaaaaaa-1111-4444-8111-aaaaaaaaaaaa','trust','{"userId":"bbbbbbbb-1111-4444-8111-bbbbbbbbbbbb"}');
select pg_temp.assert_moderation((public.catalog_submit_correction('bbbbbbbb-1111-4444-8111-bbbbbbbbbbbb', 'CORRECT0002', null,
  '{"title":"Trusted edit","metadataVersion":1,"credits":[{"name":"Fixture artist"}]}', 'YouTube source title', false)->>'status') = 'published', 'trusted correction did not publish');
select pg_temp.assert_moderation((public.catalog_admin_list('corrections','CORRECT0002',0)->0->'before'->>'title') = 'YouTube source title', 'source title for new song was not retained');
select public.catalog_admin_update('aaaaaaaa-1111-4444-8111-aaaaaaaaaaaa','untrust','{"userId":"bbbbbbbb-1111-4444-8111-bbbbbbbbbbbb"}');
select pg_temp.assert_moderation(not public.catalog_is_trusted_user('bbbbbbbb-1111-4444-8111-bbbbbbbbbbbb'), 'revocation did not take effect');

select public.publish_music_catalog_artist('UC0123456789012345678901','Artist channel','d709ef7c-a513-4aa2-ac07-1817c86fd457');
select public.catalog_admin_update('aaaaaaaa-1111-4444-8111-aaaaaaaaaaaa','save-artist',
  '{"channelId":"UC0123456789012345678901","name":"Manually fixed channel","musicbrainzId":null}');
select public.publish_music_catalog_artist('UC0123456789012345678901','Overwrite attempt','d709ef7c-a513-4aa2-ac07-1817c86fd457');
select pg_temp.assert_moderation((select name = 'Manually fixed channel' and artist_id is null
  from public.music_catalog_artist_channels where youtube_id = 'UC0123456789012345678901'), 'provider overwrote an artist correction');

reset role;
set local role anon;
select pg_temp.assert_moderation((select edited_at is not null and title = 'Corrected title' from public.music_catalog_songs where youtube_id = 'CORRECT0001'), 'public cannot read corrected song');
reset role;
select 'PASS: private correction history, review, trust and revocation, conflict handling and protected edits' as result;
rollback;
