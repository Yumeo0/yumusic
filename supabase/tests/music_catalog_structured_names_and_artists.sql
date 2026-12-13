begin;

create function pg_temp.assert_structured(ok boolean, message text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception '%', message; end if; end $$;

insert into auth.users (id, email, email_confirmed_at) values
  ('b1000000-0000-4000-8000-000000000001','structured-admin@example.test',now()),
  ('b1000000-0000-4000-8000-000000000002','structured-author@example.test',now());

select pg_temp.assert_structured((select relrowsecurity from pg_class
  where oid = 'music_catalog_private.artist_corrections'::regclass), 'artist corrections lack RLS');
select pg_temp.assert_structured(not exists (
  select from unnest(array['anon','authenticated']) client
  where has_table_privilege(client, 'music_catalog_private.artist_corrections', 'select,insert,update,delete')
    or has_schema_privilege(client, 'music_catalog_private', 'usage')
    or exists (
      select from pg_proc p where p.pronamespace in ('public'::regnamespace, 'music_catalog_private'::regnamespace)
        and p.proname in ('catalog_submit_artist_correction','catalog_submit_correction','catalog_admin_update',
          'catalog_admin_list','catalog_admin_list_artists','review_artist_correction','artist_snapshot',
          'apply_artist_edit','publish_client_catalog_artist','publish_client_catalog_video')
        and has_function_privilege(client, p.oid, 'execute')
    )
), 'a client can bypass moderation');

set local role service_role;
select pg_temp.assert_structured(
  music_catalog_private.valid_catalog_language(null)
  and music_catalog_private.valid_catalog_language('ja-Latn')
  and not music_catalog_private.valid_catalog_language('ja_Latn')
  and music_catalog_private.valid_name_entries(null, false)
  and music_catalog_private.valid_name_entries('[{"value":"Singer","type":"legal","primary":false}]', true)
  and not music_catalog_private.valid_name_entries('[{"value":"Singer","type":"legal"}]', false)
  and not music_catalog_private.valid_name_entries('[{"value":"   ","type":"alias"}]', false)
  and not music_catalog_private.valid_name_entries('[{"value":"Singer"}]', true)
  and not music_catalog_private.valid_name_entries('[{"value":"Singer","type":"alias","language":"bad!"}]', true)
  and not music_catalog_private.valid_name_entries('[{"value":"Singer","type":"alias","primary":"true"}]', true)
  and not music_catalog_private.valid_name_entries('{}', true)
  and not music_catalog_private.valid_name_entries((select jsonb_agg(jsonb_build_object('value', n::text, 'type', 'alias'))
    from generate_series(1,33) n), true), 'invalid structured name validation');
select pg_temp.assert_structured(music_catalog_private.normalize_name_entries(
  '[{"value":" Original ","type":"alias"},{"value":" Cafe\u0301 ","type":"alias","primary":false},
    {"value":"Caf\u00e9","type":"translation","language":"fr","primary":true},
    {"value":" ","type":"alias"},{"value":"Other","type":"alias","primary":false}]', 'original', false)
    = '[{"value":"Caf\u00e9","type":"translation","language":"fr","primary":true},{"value":"Other","type":"alias"}]',
  'canonical, NFC, duplicate or optional field normalization failed');

do $$
declare
  admin_id uuid := 'b1000000-0000-4000-8000-000000000001';
  author uuid := 'b1000000-0000-4000-8000-000000000002';
  video text := 'STRUCTURED1';
  channel text := 'UC0000000000000000000011';
  new_channel text := 'UC0000000000000000000012';
  identity_id uuid;
  source jsonb := '{
    "title":"Song","titleLanguage":"ja","titleType":"original","metadataVersion":3,
    "alternativeTitleEntries":[{"value":"Another","type":"translation","language":"en"}],
    "credits":[{"name":"Artist","channelId":"UC0000000000000000000011","artistMbid":"b2000000-0000-4000-8000-000000000001"}],
    "recordingChecked":true,"recordingStatus":"matched","recordingSource":"metadata",
    "recordingMbid":"b3000000-0000-4000-8000-000000000001"}';
  artists jsonb := '[{"youtubeId":"UC0000000000000000000011","name":"Artist",
    "artistMbid":"b2000000-0000-4000-8000-000000000001","nameLanguage":"ja","nameType":"original",
    "alternativeNames":["Artist Alias"],"alternativeNameEntries":[{"value":"Artist Alias","type":"legal"}]}]';
  proposed jsonb;
  submitted jsonb;
  other jsonb;
  edited timestamptz;
  snapshot jsonb;
begin
  perform pg_temp.assert_structured(public.publish_client_catalog_video(video, null, source, artists, '[]', 1)
    = 'accepted', 'video publication failed');
  snapshot := public.catalog_admin_list('songs',video,0)->0->'song';
  perform pg_temp.assert_structured(snapshot->>'titleLanguage' = 'ja' and snapshot->>'titleType' = 'original'
    and snapshot->'alternativeTitleEntries' = source->'alternativeTitleEntries'
    and snapshot->'alternativeTitles' = '["Another"]', 'structured song snapshot missing');
  snapshot := public.catalog_admin_list_artists(channel,0)->0;
  identity_id := (snapshot->>'artistId')::uuid;
  perform pg_temp.assert_structured(snapshot->>'nameLanguage' = 'ja' and snapshot->>'nameType' = 'original'
    and snapshot->'alternativeNameEntries' = artists->0->'alternativeNameEntries'
    and snapshot->'channels'->0->'alternativeNameEntries' = artists->0->'alternativeNameEntries'
    and snapshot->'channels'->0->>'nameType' = 'original', 'verified artist names were not shared');

  proposed := jsonb_build_object('title','Song','credits',source->'credits','titleLanguage','en');
  submitted := public.catalog_submit_correction(author,video,null,proposed,null,false);
  perform pg_temp.assert_structured(submitted->>'status' = 'pending'
    and public.catalog_admin_list('corrections', video, 0)->0->>'kind' = 'song',
    'language-only edit did not enter song review');
  perform pg_temp.assert_structured(public.catalog_admin_update(admin_id,'approve',submitted) = 'published',
    'language-only edit could not publish');
  select edited_at into edited from public.music_catalog_songs where youtube_id = video;
  proposed := proposed || '{"titleType":"translation"}';
  perform pg_temp.assert_structured(public.catalog_submit_correction(admin_id,video,edited,proposed,null,true)->>'status'
    = 'published', 'type-only edit was dismissed');
  select edited_at into edited from public.music_catalog_songs where youtube_id = video;
  proposed := proposed || '{"alternativeTitleEntries":[{"value":" Another ","type":"romanization","language":"ja-Latn"}]}';
  perform pg_temp.assert_structured(public.catalog_submit_correction(admin_id,video,edited,proposed,null,true)->>'status'
    = 'published', 'entry-only edit was dismissed');
  select edited_at into edited from public.music_catalog_songs where youtube_id = video;
  perform pg_temp.assert_structured(public.catalog_submit_correction(admin_id,video,edited,proposed,null,true)->>'status'
    = 'unchanged', 'equivalent song proposal was not normalized');
  perform public.publish_client_catalog_video(video,
    (select verified_at from public.music_catalog_songs where youtube_id = video),source,artists,'[]',1);
  perform pg_temp.assert_structured((select title_language = 'en' and title_type = 'translation'
    and alternative_title_entries_override->0->>'language' = 'ja-Latn'
    and alternative_titles_override = array['Another'] and recording_source = 'metadata'
    and recording_mbid = (source->>'recordingMbid')::uuid from public.music_catalog_songs where youtube_id = video),
    'song refresh lost manual metadata or reset the recording match');

  proposed := '{"name":"Edited Artist","nameLanguage":"fr","nameType":"alias",
    "alternativeNameEntries":[{"value":"Alternate","type":"translation","language":"en"}],"reason":"new spelling"}';
  submitted := public.catalog_submit_artist_correction(author,null,channel,null,proposed,false);
  perform public.catalog_submit_artist_correction(author,null,channel,null,proposed,false);
  snapshot := public.catalog_admin_list('corrections','new spelling',0);
  perform pg_temp.assert_structured(submitted->>'status' = 'pending' and jsonb_array_length(snapshot) = 1
    and snapshot->0->>'kind' = 'artist' and (snapshot->0->>'artistId')::uuid = identity_id
    and snapshot->0->>'channelId' = channel and snapshot->0->'before'->>'name' = 'Artist'
    and music_catalog_private.artist_snapshot(null,channel)->>'name' = 'Artist'
    and public.catalog_admin_list('users','structured-author',0)->0->>'corrections' = '2',
    'pending artist correction, deduplication, or combined history failed');
  other := public.catalog_submit_artist_correction(author,identity_id,null,null,'{"name":"Competing"}',false);
  perform pg_temp.assert_structured(public.catalog_admin_update(admin_id,'approve-artist',submitted) = 'published',
    'artist approval failed');
  perform pg_temp.assert_structured(public.catalog_admin_update(admin_id,'approve-artist',other) = 'conflict',
    'stale artist approval overwrote another channel edit');
  perform pg_temp.assert_structured(public.catalog_admin_update(admin_id,'reject-artist',other) = 'rejected',
    'artist rejection failed');
  perform pg_temp.assert_structured(public.catalog_admin_update(admin_id,'approve-artist',other) = 'already_reviewed',
    'rejected artist proposal could still publish');
  perform public.publish_client_catalog_artist(channel, 'Overwrite', null, '{}', null, 'de', 'legal', '[]');
  snapshot := music_catalog_private.artist_snapshot(null,channel);
  edited := (snapshot->>'editedAt')::timestamptz;
  perform pg_temp.assert_structured(edited is not null and snapshot->>'name' = 'Edited Artist'
    and snapshot->>'nameLanguage' = 'fr' and snapshot->'alternativeNames' = '["Alternate"]'
    and snapshot->'alternativeNameEntries' = proposed->'alternativeNameEntries'
    and (select alternative_name_entries_override is null and edited_at is not null and name_language = 'fr'
      from public.music_catalog_artist_channels where youtube_id = channel), 'automatic publication overwrote artist edits');
  perform pg_temp.assert_structured(public.catalog_submit_artist_correction(author,null,channel,edited,proposed,false)
    ->>'status' = 'unchanged', 'unchanged artist edit entered review');
  perform pg_temp.assert_structured(public.catalog_submit_artist_correction(author,null,channel,null,proposed,false)
    ->>'status' = 'conflict', 'stale artist submission was accepted');

  perform public.catalog_admin_update(admin_id,'trust',jsonb_build_object('userId',author));
  proposed := '{"name":"Early Artist","nameLanguage":"es","nameType":"original","alternativeNames":["Early Alias"]}';
  submitted := public.catalog_submit_artist_correction(author,null,new_channel,null,proposed,false);
  perform pg_temp.assert_structured(submitted->>'status' = 'published' and (select edited_at is not null
    and verified_at is not null and alternative_name_entries_override = '[{"value":"Early Alias","type":"alias"}]'
    from public.music_catalog_artist_channels where youtube_id = new_channel), 'trusted pre-sync channel edit failed');
  select edited_at into edited from public.music_catalog_artist_channels where youtube_id = new_channel;
  proposed := proposed || '{"musicbrainzId":"b2000000-0000-4000-8000-000000000002"}';
  submitted := public.catalog_submit_artist_correction(admin_id,null,new_channel,edited,proposed,true);
  perform pg_temp.assert_structured(submitted->>'status' = 'published' and (select artist_id is not null
    and alternative_names_override is null and alternative_name_entries_override is null
    from public.music_catalog_artist_channels where youtube_id = new_channel), 'admin could not link the channel');
  perform pg_temp.assert_structured(public.catalog_admin_update(admin_id,'save-artist-aliases',
    jsonb_build_object('id',identity_id,'musicbrainzId',proposed->>'musicbrainzId')) = 'conflict',
    'a conflicting MusicBrainz identity was overwritten');

  perform public.publish_client_catalog_artist(p_youtube_id => 'UC0000000000000000000013', p_name => 'Standalone',
    p_musicbrainz_id => null, p_alternative_names => '{}', p_name_language => 'de', p_name_type => 'original',
    p_alternative_name_entries => '[{"value":"Variant","type":"translation"}]');
  perform pg_temp.assert_structured(music_catalog_private.artist_snapshot(null,'UC0000000000000000000013')
    @> '{"nameLanguage":"de","nameType":"original","alternativeNames":["Variant"]}',
    'named artist publisher failed with omitted MusicBrainz aliases');

  perform pg_temp.assert_structured(public.catalog_admin_update(admin_id,'save-artist',
    '{"channelId":"UC0000000000000000000013","name":"Edited channel","nameLanguage":"en","nameType":"alias",
      "alternativeNameEntries":[{"value":"Other channel","type":"original","language":"de"}]}') = 'updated',
    'admin channel save failed');
  submitted := public.catalog_submit_artist_correction(admin_id,identity_id,null,
    (snapshot->>'editedAt')::timestamptz,'{"name":"Hijack","channelId":"UC0000000000000000000013"}',true);
  perform pg_temp.assert_structured(submitted->>'status' = 'conflict'
    and public.catalog_admin_list('corrections','Hijack',0) = '[]'
    and music_catalog_private.artist_snapshot(null,'UC0000000000000000000013')
      @> '{"name":"Edited channel","nameLanguage":"en","nameType":"alias","alternativeNames":["Other channel"]}',
    'a different artist could overwrite a curated channel or leave a pending proposal');
  perform pg_temp.assert_structured(public.catalog_admin_update(admin_id,'save-artist-aliases',
    jsonb_build_object('id',identity_id,'musicbrainzId','b2000000-0000-4000-8000-000000000003',
      'nameLanguage','it','nameType','original','alternativeNameEntries','[]'::jsonb)) = 'updated',
    'admin could not replace a MusicBrainz ID and clear shared aliases');
  snapshot := music_catalog_private.artist_snapshot(identity_id,channel);
  perform pg_temp.assert_structured(snapshot @> '{"nameLanguage":"it","nameType":"original","alternativeNames":[],
    "alternativeNameEntries":[],"musicbrainzId":"b2000000-0000-4000-8000-000000000003"}',
    'admin identity save lost structured fields');
  submitted := public.catalog_submit_artist_correction(admin_id,identity_id,channel,
    (snapshot->>'editedAt')::timestamptz,'{"name":"Independent","musicbrainzId":null}',true);
  snapshot := music_catalog_private.artist_snapshot(null,channel);
  perform pg_temp.assert_structured(submitted->>'status' = 'published'
    and snapshot @> '{"name":"Independent","artistId":null,"musicbrainzId":null}'
    and music_catalog_private.artist_snapshot(identity_id,null)->>'musicbrainzId' = 'b2000000-0000-4000-8000-000000000003',
    'unlinking the channel damaged the shared identity');

  -- Fill this account's remaining quota across both kinds.
  insert into music_catalog_private.corrections(youtube_id,submitted_by,before_data,proposed_data)
    select video, author, '{}', '{}' from generate_series(1,16);
  perform pg_temp.assert_structured(public.catalog_submit_artist_correction(author,null,channel,
    (snapshot->>'editedAt')::timestamptz,proposed,false)->>'status' = 'rate_limited'
    and public.catalog_submit_correction(author,video,(select edited_at from public.music_catalog_songs where youtube_id = video),
      '{"title":"More","credits":[]}',null,false)->>'status' = 'rate_limited', 'correction quota was not shared');
end;
$$;

reset role;
select 'PASS: structured names, publication, artist and song moderation, shared quota and permissions' as result;
rollback;
