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

select public.publish_music_catalog_video('METADATA002',
  '{"title":"Track","metadataVersion":3,"recordingChecked":true,"recordingStatus":"ambiguous","recordingCandidates":["d709ef7c-a513-4aa2-ac07-1817c86fd457"],"credits":[{"name":"Singer"}],"titleMetadata":{"version":3,"tags":["cover"]}}', null, false);

do $$
declare
  actor uuid := 'd2be1f42-a066-4695-89d1-1aa12da93455';
  video text := 'METADATA002';
  correction jsonb := '{"title":"Track","metadataVersion":3,"credits":[{"name":"Singer"}],
    "classification":{"tags":["remix"],"remixTypes":["donk"],"mixNames":["200 BPM Mix"],"versions":["live"],"credits":[{"tag":"remix","author":"DJ"}]}}';
  clear_classification jsonb := '{"tags":[],"remixTypes":[],"mixNames":[],"versions":[],"credits":[]}';
  submission jsonb;
  edited timestamptz;
begin
  submission := public.catalog_submit_correction(actor, video, null, correction, null, false);
  perform pg_temp.assert_title_metadata(submission->>'status' = 'pending', 'classification-only edit bypassed review');
  perform pg_temp.assert_title_metadata((select classification_override is null and edited_at is null
    from public.music_catalog_songs where youtube_id = video), 'pending classification reached the catalog');
  perform pg_temp.assert_title_metadata((public.catalog_admin_list('corrections', video, 0)
    ->0->'before'->'classification'->'tags') = '["cover"]', 'history lost the original classification');

  perform public.publish_music_catalog_video(video,
    '{"title":"Refreshed Track","metadataVersion":4,"recordingChecked":false,"credits":[{"name":"Singer"}],"titleMetadata":{"version":4,"tags":["cover"]}}',
    null, false);
  perform pg_temp.assert_title_metadata(public.catalog_admin_update(actor, 'approve', jsonb_build_object('id', submission->>'id'))
    = 'published', 'classification approval failed');
  perform pg_temp.assert_title_metadata((select edited_at is not null and title = 'Refreshed Track'
    and recording_status = 'ambiguous' and classification_override = correction->'classification'
    from public.music_catalog_songs where youtube_id = video), 'classification-only edit changed unrelated metadata');
  perform pg_temp.assert_title_metadata(exists(select from music_catalog_private.recording_candidates where youtube_id = video),
    'classification-only edit deleted recording candidates');
  perform pg_temp.assert_title_metadata((public.catalog_admin_list('songs', video, 0)->0->'song'->'classification')
    = correction->'classification', 'admin view lost the override');

  perform public.publish_music_catalog_video(video,
    '{"title":"Automatic overwrite","metadataVersion":5,"recordingChecked":false,"credits":[],"titleMetadata":{"version":5,"tags":["edit"]}}',
    null, false);
  perform pg_temp.assert_title_metadata((select title_metadata->'tags' = '["edit"]'
    and classification_override = correction->'classification' from public.music_catalog_songs where youtube_id = video),
    'automatic refresh overwrote the manual classification');
  select edited_at into edited from public.music_catalog_songs where youtube_id = video;
  correction := correction || jsonb_build_object('title', 'Refreshed Track', 'classification', clear_classification);
  perform pg_temp.assert_title_metadata((public.catalog_submit_correction(actor, video, null, correction, null, true)->>'status')
    = 'conflict', 'stale proposal could overwrite the override');
  submission := public.catalog_submit_correction(actor, video, edited, correction, null, true);
  perform pg_temp.assert_title_metadata(submission->>'status' = 'published', 'empty override could not clear the classification');
  perform pg_temp.assert_title_metadata((public.catalog_admin_list('corrections', submission->>'id', 0)
    ->0->'before'->'classification'->'tags') = '["remix"]', 'review history lost the cleared classification');
end;
$$;

reset role;
set local role anon;
select pg_temp.assert_title_metadata((select title_metadata->>'version' = '4' from public.music_catalog_songs where youtube_id = 'METADATA001'), 'public read omitted the derived metadata');
select pg_temp.assert_title_metadata(not has_column_privilege('authenticated','public.music_catalog_songs','title_metadata','update'), 'direct app client can update derived metadata');
select pg_temp.assert_title_metadata((select classification_override->'tags' = '[]' from public.music_catalog_songs where youtube_id = 'METADATA002'), 'public read lost the empty override');
select pg_temp.assert_title_metadata(not has_column_privilege('authenticated','public.music_catalog_songs','classification_override','update'), 'direct app client can update the override');
reset role;
select 'PASS: derived metadata, classification review and clearing, public reads, and manual correction protection' as result;
rollback;
