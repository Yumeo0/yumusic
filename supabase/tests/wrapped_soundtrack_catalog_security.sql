begin;

create function pg_temp.assert_catalog(ok boolean, message text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception '%', message; end if; end $$;

select pg_temp.assert_catalog(not has_table_privilege('anon', 'public.music_catalog_songs', 'insert'), 'anonymous insert access');
select pg_temp.assert_catalog(not has_table_privilege('authenticated', 'public.music_catalog_songs', 'insert'), 'authenticated insert access');
select pg_temp.assert_catalog(not has_column_privilege('authenticated', 'public.music_catalog_songs', 'recording_mbid', 'update'), 'direct recording update access');
select pg_temp.assert_catalog(not has_column_privilege('authenticated', 'public.music_catalog_artists', 'musicbrainz_id', 'update'), 'direct artist update access');
select pg_temp.assert_catalog(not has_table_privilege('authenticated', 'public.music_catalog_highlights', 'insert'), 'direct highlight insert access');
select pg_temp.assert_catalog(not has_schema_privilege('authenticated', 'music_catalog_private', 'usage'), 'private catalog schema access');
select pg_temp.assert_catalog(not has_function_privilege('anon', 'public.claim_music_catalog_job(text,text)', 'execute'), 'anonymous lease access');
select pg_temp.assert_catalog(not has_function_privilege('authenticated', 'public.publish_music_catalog_video(text,jsonb,jsonb,boolean)', 'execute'), 'authenticated publish access');
select pg_temp.assert_catalog(not has_function_privilege('authenticated', 'public.withdraw_music_catalog_video(text)', 'execute'), 'authenticated withdrawal access');
select pg_temp.assert_catalog(not has_function_privilege('authenticated', 'public.allow_music_catalog_submission(uuid,boolean)', 'execute'), 'authenticated quota reservation access');

select set_config('test.catalog_user', gen_random_uuid()::text, true);
insert into auth.users (id) values (current_setting('test.catalog_user')::uuid);
update music_catalog_private.provider_limits set window_start = '-infinity', requests = 0;

set local role service_role;

do $$
declare
  lease uuid;
begin
  lease := public.claim_music_catalog_job('video', 'CATALOG0001');
  perform pg_temp.assert_catalog(lease is not null, 'service could not claim a new lease');
  perform pg_temp.assert_catalog(public.claim_music_catalog_job('video', 'CATALOG0001') is null, 'duplicate live lease');
  perform public.release_music_catalog_job('video', 'CATALOG0001', gen_random_uuid());
  perform pg_temp.assert_catalog(public.claim_music_catalog_job('video', 'CATALOG0001') is null, 'incorrect lease token released job');
  perform public.release_music_catalog_job('video', 'CATALOG0001', lease);
  perform pg_temp.assert_catalog(public.claim_music_catalog_job('video', 'CATALOG0001') is not null, 'released lease could not be reclaimed');
  perform pg_temp.assert_catalog(public.reserve_music_catalog_provider_slot(), 'first provider slot denied');
  perform pg_temp.assert_catalog(not public.reserve_music_catalog_provider_slot(), 'provider slots were not rate limited');
  for i in 1..40 loop
    perform pg_temp.assert_catalog(public.allow_music_catalog_submission(current_setting('test.catalog_user')::uuid), 'submission quota denied too early');
  end loop;
  perform pg_temp.assert_catalog(not public.allow_music_catalog_submission(current_setting('test.catalog_user')::uuid), 'account submission limit ignored');
  for i in 1..20 loop
    perform pg_temp.assert_catalog(public.allow_music_catalog_submission(current_setting('test.catalog_user')::uuid, true), 'verified follow-up denied too early');
  end loop;
  perform pg_temp.assert_catalog(not public.allow_music_catalog_submission(current_setting('test.catalog_user')::uuid, true), 'follow-up quota ignored');
  update music_catalog_private.provider_limits set requests = 1000 where provider = 'youtube';
  perform pg_temp.assert_catalog(not public.allow_music_catalog_submission(gen_random_uuid(), true), 'follow-up bypassed the global daily limit');
  update music_catalog_private.provider_limits set requests = 60 where provider = 'youtube';
end;
$$;

select public.publish_music_catalog_video(
  'CATALOG0001',
  '{
    "title":"Fixture song",
    "metadataVersion":2,
    "upload":false,
    "recordingChecked":true,
    "recordingMbid":"657d208d-0c1a-456b-97fd-d42239da7400",
    "credits":[
      {"name":"Fixture artist","artistMbid":"aa0e6aad-4966-4f3f-9581-deca30219636","channelId":"UC0123456789012345678901","channelVerified":true},
      {"name":"Guest performer","channelId":"UC0123456789012345678902"}
    ]
  }',
  '{"analyzer":"harmonix-fold0-v1","durationMs":140000,"startMs":25000,"endMs":54000,"label":"chorus"}',
  false
);
select pg_temp.assert_catalog((select count(*) = 1 from music_catalog_private.highlight_candidates
  where youtube_id = 'CATALOG0001'), 'untrusted timing was not staged');
select pg_temp.assert_catalog(not exists (select from public.music_catalog_highlights
  where youtube_id = 'CATALOG0001'), 'untrusted timing was published');
select pg_temp.assert_catalog(not exists (select from public.music_catalog_artist_channels
  where youtube_id = 'UC0123456789012345678902'), 'unverified credit became a global channel link');

select public.publish_music_catalog_video(
  'CATALOG0001',
  '{"title":"Fixture song (clean)","upload":null,"metadataVersion":2,"recordingChecked":false,"credits":[{"name":"Fixture artist"},{"name":"Guest performer","channelId":"UC0123456789012345678902"}]}',
  null, false
);
select public.publish_music_catalog_video(
  'CATALOG0001',
  '{"title":"Stale title","metadataVersion":1,"recordingChecked":false,"credits":[]}', null, false
);
select public.publish_music_catalog_video(
  'CATALOG0001', null,
  '{"analyzer":"harmonix-fold0-v1","durationMs":140000,"startMs":26000,"endMs":54000,"label":"chorus"}',
  true
);
select pg_temp.assert_catalog(not exists (select from music_catalog_private.highlight_candidates
  where youtube_id = 'CATALOG0001'), 'promoted cue left staged candidates');

select public.publish_music_catalog_video(
  'CATALOG0001', null,
  '{"analyzer":"harmonix-fold0-v1","durationMs":160000,"startMs":33000,"endMs":54000,"label":"chorus"}',
  false
);
select pg_temp.assert_catalog(exists (select from music_catalog_private.highlight_candidates
  where youtube_id = 'CATALOG0001' and duration_ms = 160000), 'changed media duration did not stage a new cue');
select pg_temp.assert_catalog(exists (select from public.music_catalog_highlights
  where youtube_id = 'CATALOG0001' and duration_ms = 140000), 'untrusted timing replaced an existing cue');

select public.publish_music_catalog_video(
  'CATALOG0002',
  '{"title":"Other upload","recordingMbid":"657d208d-0c1a-456b-97fd-d42239da7400","metadataVersion":2,"recordingChecked":true,"credits":[]}',
  null, false
);
select public.publish_music_catalog_artist('UC0123456789012345678903', 'Fixture alias', 'aa0e6aad-4966-4f3f-9581-deca30219636');
select public.publish_music_catalog_artist('UC0123456789012345678904', 'Unknown artist', null);

select public.publish_music_catalog_video(
  'CATALOG0002',
  '{"title":"Other upload","metadataVersion":2,"recordingChecked":false,"credits":[{"name":"Fixture alias","channelId":"UC0123456789012345678903"},{"name":"Different artist","channelId":"UC0123456789012345678903"}]}',
  null, false
);
select pg_temp.assert_catalog((
  select array_agg(artist_id is not null order by position) = array[true, false]
  from public.music_catalog_song_credits where youtube_id = 'CATALOG0002'
), 'verified channel mapping was reused without a matching credited name');

insert into public.music_catalog_songs (youtube_id, title, artist_credit, recording_mbid)
values ('CATALOG0004', 'Legacy guess', 'Fixture artist', '657d208d-0c1a-456b-97fd-d42239da7400');
select public.publish_music_catalog_video(
  'CATALOG0004',
  '{"title":"Legacy guess","metadataVersion":2,"recordingChecked":false,"credits":[]}', null, false
);
select pg_temp.assert_catalog((
  select recording_mbid is not null and recording_checked_at is null
  from public.music_catalog_songs where youtube_id = 'CATALOG0004'
), 'transient failure removed a previous recording');
select public.publish_music_catalog_video(
  'CATALOG0004',
  '{"title":"Legacy guess","metadataVersion":2,"recordingChecked":true,"credits":[]}', null, false
);
select pg_temp.assert_catalog((
  select recording_mbid is null and recording_checked_at is not null
  from public.music_catalog_songs where youtube_id = 'CATALOG0004'
), 'a completed no-match verified a legacy guess');

select public.publish_music_catalog_video(
  'CATALOG0005',
  '{
    "title":"Ambiguous title","metadataVersion":2,"recordingChecked":true,"recordingStatus":"ambiguous",
    "recordingSource":"metadata","credits":[],
    "recordingCandidates":["657d208d-0c1a-456b-97fd-d42239da7400","b35e3925-eb37-4894-8e89-5b7101828679"]
  }', null, false
);
select pg_temp.assert_catalog((
  select count(*) = 2 from music_catalog_private.recording_candidates where youtube_id = 'CATALOG0005'
), 'ambiguous recordings were not staged for review');
select pg_temp.assert_catalog((
  select recording_status = 'ambiguous' and recording_source = 'metadata' and recording_mbid is null
  from public.music_catalog_songs where youtube_id = 'CATALOG0005'
), 'ambiguous recording was not kept separate from a match');
select public.publish_music_catalog_video(
  'CATALOG0005',
  '{
    "title":"Ambiguous title","metadataVersion":2,"recordingChecked":true,"recordingStatus":"matched",
    "recordingSource":"youtube_url","credits":[],"recordingMbid":"b35e3925-eb37-4894-8e89-5b7101828679"
  }', null, false
);
select pg_temp.assert_catalog(not exists (select from music_catalog_private.recording_candidates
  where youtube_id = 'CATALOG0005'), 'confirmed recording left staged candidates');

do $$ begin
  begin
    perform public.publish_music_catalog_video(
      'CATALOG0003',
      '{"title":"Invalid timing","metadataVersion":2,"recordingChecked":false,"credits":[]}',
      '{"analyzer":"harmonix-fold0-v1","durationMs":100000,"startMs":99000,"endMs":105000,"label":"chorus"}',
      true
    );
    raise exception 'out-of-range timing accepted';
  exception when check_violation then null;
  end;
  perform pg_temp.assert_catalog(not exists (select from public.music_catalog_songs
    where youtube_id = 'CATALOG0003'), 'invalid timing left a partial metadata write');
end $$;

reset role;
set local role anon;
select pg_temp.assert_catalog((
  select s.title = 'Fixture song (clean)' and s.upload = false and s.metadata_version = 2
    and s.recording_checked_at is not null and s.verified_at is not null
    and s.recording_mbid = '657d208d-0c1a-456b-97fd-d42239da7400'
    and h.start_ms = 26000 and h.label = 'chorus'
  from public.music_catalog_songs s
  join public.music_catalog_highlights h on h.youtube_id = s.youtube_id
  where s.youtube_id = 'CATALOG0001'
), 'public lookup or metadata preservation failed');
select pg_temp.assert_catalog((
  select array_agg(c.credited_name order by c.position) = array['Fixture artist', 'Guest performer']
    and array_agg(c.channel_id order by c.position) = array['UC0123456789012345678901', 'UC0123456789012345678902']
    and count(*) filter (where c.artist_id is not null) = 1
  from public.music_catalog_song_credits c where c.youtube_id = 'CATALOG0001'
), 'ordered credits or verified artist reference missing');
select pg_temp.assert_catalog((
  select count(*) = 2 from public.music_catalog_songs
  where recording_mbid = '657d208d-0c1a-456b-97fd-d42239da7400' and youtube_id in ('CATALOG0001', 'CATALOG0002')
), 'separate YouTube uploads could not share a recording');
select pg_temp.assert_catalog((
  select count(*) = 2 from public.music_catalog_artist_channels c
  join public.music_catalog_artists a on a.id = c.artist_id
  where a.musicbrainz_id = 'aa0e6aad-4966-4f3f-9581-deca30219636'
    and c.youtube_id in ('UC0123456789012345678901', 'UC0123456789012345678903')
), 'separate YouTube channels could not share an artist');
select pg_temp.assert_catalog((
  select name = 'Unknown artist' and checked_at is not null and artist_id is null
  from public.music_catalog_artist_channels where youtube_id = 'UC0123456789012345678904'
), 'completed no-match artist lookup was lost');
select pg_temp.assert_catalog((
  select recording_status = 'matched' and recording_source = 'youtube_url'
    and recording_mbid = 'b35e3925-eb37-4894-8e89-5b7101828679'
  from public.music_catalog_songs where youtube_id = 'CATALOG0005'
), 'verified recording source was not published');

reset role;
set local role service_role;
select public.withdraw_music_catalog_artist('UC0123456789012345678901');
select pg_temp.assert_catalog(not exists (select from public.music_catalog_artist_channels
  where youtube_id = 'UC0123456789012345678901'), 'channel withdrawal left its mapping');
select pg_temp.assert_catalog((
  select channel_id is null and artist_id is not null from public.music_catalog_song_credits
  where youtube_id = 'CATALOG0001' and position = 0
), 'channel withdrawal did not preserve the artist credit');
select public.withdraw_music_catalog_video('CATALOG0001');
select pg_temp.assert_catalog(not exists (select from public.music_catalog_highlights
  where youtube_id = 'CATALOG0001'), 'video withdrawal left highlights');
select pg_temp.assert_catalog(not exists (select from public.music_catalog_song_credits
  where youtube_id = 'CATALOG0001'), 'video withdrawal left credits');

reset role;
select 'PASS: public reads, service-only writes, ordered credits, mapped channels, trusted cues, and quotas' as result;
rollback;
