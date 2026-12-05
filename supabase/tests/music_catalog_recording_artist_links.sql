begin;

create function pg_temp.assert_recording_link(ok boolean, message text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception '%', message; end if; end $$;

create function pg_temp.publish_recording(
  video text, channel text, credited_name text, artist_mbid uuid,
  status text default 'matched', source text default 'metadata'
) returns void language sql as $$
  select public.publish_music_catalog_video(video, jsonb_build_object(
    'title', 'Fixture recording', 'metadataVersion', 3, 'recordingChecked', true,
    'recordingMbid', case when status = 'matched' then gen_random_uuid() end,
    'recordingStatus', status, 'recordingSource', source,
    'credits', jsonb_build_array(jsonb_build_object(
      'name', credited_name, 'channelId', channel, 'artistMbid', artist_mbid
    ))
  ), null, false);
$$;

set local role service_role;

-- A verified channel can be linked when the matching recording arrives.
select public.publish_music_catalog_artist_names('UC0000000000000000000001','Artist One',null,'{}',true);
select pg_temp.publish_recording('LINK0000001','UC0000000000000000000001','artist one','10000000-0000-4000-8000-000000000001');
select pg_temp.assert_recording_link((public.catalog_admin_list('artists','artist one',0)->0->>'musicbrainzId')
  = '10000000-0000-4000-8000-000000000001'
  and jsonb_array_length(public.catalog_admin_list('artists','artist one',0)) = 1,
  'a confirmed recording and equal credit name did not join the two rows');

-- The same link is available when channel verification happens later.
select pg_temp.publish_recording('LINK0000002','UC0000000000000000000002','Artist Reading','10000000-0000-4000-8000-000000000002','matched','youtube_url');
select pg_temp.assert_recording_link(not exists(select from public.music_catalog_artist_channels
  where youtube_id = 'UC0000000000000000000002'), 'a recording created an unverified channel');
select public.publish_music_catalog_artist_names('UC0000000000000000000002','Artist Two',null,array['Artist Reading'],true);
select pg_temp.assert_recording_link((public.catalog_admin_list('artists','artist two',0)->0->>'musicbrainzId')
  = '10000000-0000-4000-8000-000000000002', 'a confirmed recording under the verified alternate name did not link');

select pg_temp.publish_recording('LINK0000003','UC0000000000000000000003','Shared Name','10000000-0000-4000-8000-000000000003');
select pg_temp.publish_recording('LINK0000004','UC0000000000000000000003','Shared Name','10000000-0000-4000-8000-000000000004');
select public.publish_music_catalog_artist_names('UC0000000000000000000003','Shared Name',null,'{}',true);
select pg_temp.assert_recording_link((select artist_id is null from public.music_catalog_artist_channels
  where youtube_id = 'UC0000000000000000000003'), 'conflicting recording artist identities were joined');

select public.publish_music_catalog_artist_names('UC0000000000000000000004','Label Channel',null,'{}',true);
select pg_temp.publish_recording('LINK0000005','UC0000000000000000000004','Solo Performer','10000000-0000-4000-8000-000000000005');
select pg_temp.assert_recording_link((select artist_id is null from public.music_catalog_artist_channels
  where youtube_id = 'UC0000000000000000000004'), 'an uploader with a different name was joined');

select public.publish_music_catalog_artist_names('UC0000000000000000000005','Ambiguous Recording',null,'{}',true);
select pg_temp.publish_recording('LINK0000006','UC0000000000000000000005','Ambiguous Recording',
  '10000000-0000-4000-8000-000000000006','ambiguous');
select pg_temp.assert_recording_link((select artist_id is null from public.music_catalog_artist_channels
  where youtube_id = 'UC0000000000000000000005'), 'an ambiguous recording joined a channel');

select public.publish_music_catalog_artist_names('UC0000000000000000000006','Existing Link',
  '10000000-0000-4000-8000-000000000007','{}',true);
select pg_temp.publish_recording('LINK0000007','UC0000000000000000000006','Existing Link','10000000-0000-4000-8000-000000000008');
select pg_temp.assert_recording_link((select a.musicbrainz_id = '10000000-0000-4000-8000-000000000007'
  from public.music_catalog_artist_channels c join public.music_catalog_artists a on c.artist_id = a.id
  where c.youtube_id = 'UC0000000000000000000006'), 'a recording overrode an existing channel link');

select public.catalog_admin_update('20000000-0000-4000-8000-000000000001','save-artist',
  '{"channelId":"UC0000000000000000000006","name":"Existing Link","musicbrainzId":null}');
select pg_temp.publish_recording('LINK0000008','UC0000000000000000000006','Existing Link','10000000-0000-4000-8000-000000000008');
select pg_temp.assert_recording_link((select artist_id is null and edited_at is not null from public.music_catalog_artist_channels
  where youtube_id = 'UC0000000000000000000006'), 'a recording restored a link cleared by an admin');

select pg_temp.assert_recording_link(not has_function_privilege('authenticated',
  'music_catalog_private.link_artists_from_recordings(text[])','execute'), 'an app client can infer links directly');

-- A credit can be saved before MusicBrainz identifies its YouTube channel.
select pg_temp.publish_recording('LINK0000009','UC0000000000000000000007','Artist in another language',null,'no_match',null);
select pg_temp.publish_recording('LINK0000010','UC0000000000000000000007','Other credited artist',
  '10000000-0000-4000-8000-000000000009');
select public.publish_music_catalog_artist_names('UC0000000000000000000007','Artist Seven',
  '10000000-0000-4000-8000-000000000007','{}',true);
select pg_temp.assert_recording_link((select artist_id is null from public.music_catalog_song_credits
  where youtube_id = 'LINK0000009'), 'linking a channel rewrote a previously saved credit');

reset role;
set local role anon;
select pg_temp.assert_recording_link((select a.musicbrainz_id = '10000000-0000-4000-8000-000000000001'
  from public.music_catalog_artist_channels c join public.music_catalog_artists a on a.id = c.artist_id
  where c.youtube_id = 'UC0000000000000000000001'), 'the inferred link is missing from public reads');
select pg_temp.assert_recording_link((select channel_artist.musicbrainz_id = '10000000-0000-4000-8000-000000000007'
  from public.music_catalog_song_credits credit
  cross join lateral public.catalog_credit_channel_artist(credit) channel_artist
  where credit.youtube_id = 'LINK0000009'), 'a public credit without a recording did not inherit its verified channel artist');
select pg_temp.assert_recording_link(not exists (
  select from public.music_catalog_song_credits credit
  cross join lateral public.catalog_credit_channel_artist(credit) channel_artist
  where credit.youtube_id = 'LINK0000010'
), 'the verified channel superseded a separately identified performer');
reset role;
select 'PASS: recording-backed links in both publication orders, verified names, ambiguity, and manual link protection' as result;
rollback;
