begin;

create function pg_temp.assert_credit_roles(ok boolean, message text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception '%', message; end if; end $$;

insert into auth.users (id, email, email_confirmed_at)
values ('d94cc178-1922-4c8f-a485-ddd551a7b250','roles-admin@example.test',now());

set local role service_role;
do $$
declare
  actor uuid := 'd94cc178-1922-4c8f-a485-ddd551a7b250';
  video text := 'CREDITROLE1';
  source jsonb := '{
    "title":"Song","metadataVersion":3,"recordingChecked":true,"recordingStatus":"matched",
    "recordingSource":"metadata","recordingMbid":"6e4d1d8c-9ec0-477e-bfa5-edcfdbe5303b",
    "credits":[{"name":"Lead","role":"primary"},{"name":"Band","role":"additional"},{"name":"Guest","role":"featured"}]
  }';
  legacy jsonb := '{
    "title":"Song","metadataVersion":3,"recordingMbid":"6e4d1d8c-9ec0-477e-bfa5-edcfdbe5303b",
    "credits":[{"name":"Lead"},{"name":"Band"},{"name":"Guest"}]
  }';
  proposed jsonb;
  submission jsonb;
  edited timestamptz;
  checked timestamptz;
begin
  perform public.publish_music_catalog_video(video, source, null, false);
  select recording_checked_at into checked from public.music_catalog_songs where youtube_id = video;
  perform pg_temp.assert_credit_roles(
    music_catalog_private.song_snapshot(video)->'credits' = source->'credits',
    'automatic publication did not persist ordered billing roles');

  perform pg_temp.assert_credit_roles(
    public.catalog_submit_correction(actor, video, null, legacy, null, false)->>'status' = 'unchanged',
    'omitting the roles produced a spurious correction');
  proposed := jsonb_set(legacy, '{credits,2,role}', '"additional"');
  submission := public.catalog_submit_correction(actor, video, null, proposed, null, false);
  perform pg_temp.assert_credit_roles(submission->>'status' = 'pending', 'role-only correction skipped review');
  perform pg_temp.assert_credit_roles(
    music_catalog_private.song_snapshot(video)->'credits'->2->>'role' = 'featured',
    'a pending credit correction became public');
  perform pg_temp.assert_credit_roles(
    public.catalog_admin_update(actor, 'approve', jsonb_build_object('id', submission->>'id')) = 'published',
    'role-only correction did not publish');
  perform pg_temp.assert_credit_roles(
    (select recording_source = 'metadata' and recording_mbid = (source->>'recordingMbid')::uuid
      and recording_checked_at = checked and edited_at is not null from public.music_catalog_songs where youtube_id = video),
    'role-only correction reset the recording match or did not mark the song edited');
  perform public.publish_music_catalog_video(video, source, null, false);
  perform pg_temp.assert_credit_roles(
    music_catalog_private.song_snapshot(video)->'credits'->2->>'role' = 'additional',
    'an automatic refresh overwrote the edited credit role');

  select edited_at into edited from public.music_catalog_songs where youtube_id = video;
  perform pg_temp.assert_credit_roles(
    public.catalog_submit_correction(actor, video, edited, jsonb_set(legacy, '{title}', '"Corrected song"'), null, true)->>'status' = 'published',
    'a legacy title correction could not publish');
  perform pg_temp.assert_credit_roles(
    music_catalog_private.song_snapshot(video)->'credits' = jsonb_set(source->'credits', '{2,role}', '"additional"'),
    'a legacy title correction discarded existing roles');

  video := 'CREDITROLE2';
  perform public.publish_music_catalog_video(video, source, null, false);
  submission := public.catalog_submit_correction(actor, video, null, proposed, null, false);
  perform public.publish_music_catalog_video(video,
    jsonb_set(legacy || '{"recordingChecked":false}', '{credits,2,name}', '"New guest"'), null, false);
  perform pg_temp.assert_credit_roles(
    music_catalog_private.song_snapshot(video)->'credits'->0->>'role' = 'primary'
    and (music_catalog_private.song_snapshot(video)->'credits'->2->>'role') is null,
    'an older provider lost the lead role or carried a role into a different credit');
  perform pg_temp.assert_credit_roles(
    public.catalog_admin_update(actor, 'approve', jsonb_build_object('id', submission->>'id')) = 'conflict',
    'a pending billing correction applied after the credited identities changed');

  perform pg_temp.assert_credit_roles(
    music_catalog_private.derived_credit_role('{"featuredArtists":["  gUeSt  "]}', 'Guest', 2) = 'featured'
    and music_catalog_private.derived_credit_role('{"featuredArtists":["Guest"]}', 'Lead', 0) = 'primary'
    and music_catalog_private.derived_credit_role('{"featuredArtists":["Guest"]}', 'Band', 1) = 'additional'
    and music_catalog_private.derived_credit_role(null, 'Band', 1) is null,
    'existing metadata did not classify billing roles conservatively');
end;
$$;

reset role;
set local role anon;
select pg_temp.assert_credit_roles(
  (select role = 'additional' from public.music_catalog_song_credits
    where youtube_id = 'CREDITROLE1' and credited_name = 'Guest')
  and not has_column_privilege('authenticated','public.music_catalog_song_credits','role','update')
  and not has_function_privilege('authenticated','public.publish_music_catalog_video_unchecked(text,jsonb,jsonb,boolean)','execute'),
  'published roles are unreadable or app clients can bypass moderation');
reset role;
select 'PASS: credit roles, moderation, legacy input, recording preservation, and permissions' as result;
rollback;
