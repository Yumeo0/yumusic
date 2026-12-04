begin;

create function pg_temp.assert_title_metadata(ok boolean, message text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception '%', message; end if; end $$;

insert into auth.users (id, email, email_confirmed_at)
values ('d2be1f42-a066-4695-89d1-1aa12da93455', 'metadata-admin@example.test', now());

set local role service_role;
select public.publish_music_catalog_video('METADATA001',
  '{"title":"Track","metadataVersion":2,"recordingChecked":false,"credits":[{"name":"Singer"}]}', null, false);
select pg_temp.assert_title_metadata((select title_metadata is null from public.music_catalog_songs where youtube_id = 'METADATA001'), 'legacy submission stopped working');
select public.publish_music_catalog_video('METADATA001',
  '{"title":"Track","metadataVersion":3,"recordingChecked":false,"credits":[{"name":"Singer"}],"titleMetadata":{"version":3,"tags":["remix"],"remixTypes":["donk"]}}', null, false);
select pg_temp.assert_title_metadata((select title_metadata->'remixTypes' = '["donk"]' from public.music_catalog_songs where youtube_id = 'METADATA001'), 'derived metadata did not publish');
select pg_temp.assert_title_metadata((public.catalog_admin_list('songs','METADATA001',0)->0->'song'->'titleMetadata'->'tags') = '["remix"]', 'admin snapshot omitted derived metadata');
select public.catalog_submit_correction('d2be1f42-a066-4695-89d1-1aa12da93455','METADATA001', null,
  '{"title":"Corrected Track","metadataVersion":3,"credits":[{"name":"Corrected artist"}]}', null, true);
select public.publish_music_catalog_video('METADATA001',
  '{"title":"Automatic overwrite","metadataVersion":4,"recordingChecked":false,"credits":[],"titleMetadata":{"version":4,"tags":["cover"]}}', null, false);
select public.publish_music_catalog_video('METADATA001',
  '{"title":"Stale overwrite","metadataVersion":3,"recordingChecked":false,"credits":[],"titleMetadata":{"version":3,"tags":[]}}', null, false);
select pg_temp.assert_title_metadata((select title = 'Corrected Track' and artist_credit = 'Corrected artist' and edited_at is not null
  and title_metadata->'tags' = '["cover"]' from public.music_catalog_songs where youtube_id = 'METADATA001'), 'manual edits or newer derived metadata were overwritten');

reset role;
set local role anon;
select pg_temp.assert_title_metadata((select title_metadata->>'version' = '4' from public.music_catalog_songs where youtube_id = 'METADATA001'), 'public read omitted the derived metadata');
select pg_temp.assert_title_metadata(not has_column_privilege('authenticated','public.music_catalog_songs','title_metadata','update'), 'direct app client can update derived metadata');
reset role;
select 'PASS: versioned derived song metadata, public reads, and manual correction protection' as result;
rollback;
