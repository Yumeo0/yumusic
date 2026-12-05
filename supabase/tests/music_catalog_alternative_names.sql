begin;

create function pg_temp.assert_names(ok boolean, message text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception '%', message; end if; end $$;

insert into auth.users (id, email, email_confirmed_at)
values ('d94cc178-1922-4c8f-a485-ddd551a7b250','names-admin@example.test',now());

set local role service_role;
select public.publish_music_catalog_video('ALTSONG0001',
  '{"title":"Original","metadataVersion":3,"recordingChecked":true,"recordingStatus":"ambiguous","credits":[{"name":"Singer"}],"alternativeTitles":["Translation","Phonetic title"," translation ","Original"]}',
  null, false);

do $$
declare
  actor uuid := 'd94cc178-1922-4c8f-a485-ddd551a7b250';
  video text := 'ALTSONG0001';
  proposal jsonb := '{"title":"Original","metadataVersion":3,"credits":[{"name":"Singer"}],"alternativeTitles":["Second spelling","Another title"]}';
  submitted jsonb;
  edited timestamptz;
begin
  perform pg_temp.assert_names((public.catalog_admin_list('songs','phonetic title',0)->0->'song'->'alternativeTitles')
    = '["Translation","Phonetic title"]', 'source titles did not deduplicate or were not searchable');
  submitted := public.catalog_submit_correction(actor, video, null, proposal, null, false);
  perform pg_temp.assert_names(submitted->>'status' = 'pending', 'alias-only edit did not enter review');
  perform pg_temp.assert_names((select alternative_titles_override is null from public.music_catalog_songs where youtube_id = video),
    'pending aliases became public');
  perform pg_temp.assert_names((public.catalog_admin_list('corrections','another title',0)->0->'before'->'alternativeTitles')
    = '["Translation","Phonetic title"]', 'history lost the original names or search missed the proposed aliases');
  perform pg_temp.assert_names(public.catalog_admin_update(actor,'approve',jsonb_build_object('id',submitted->>'id'))
    = 'published', 'alias-only edit could not publish');
  select edited_at into edited from public.music_catalog_songs where youtube_id = video;
  perform pg_temp.assert_names((select alternative_titles_override = array['Second spelling','Another title']
    and recording_status = 'ambiguous' and edited_at is not null from public.music_catalog_songs where youtube_id = video),
    'publishing aliases cleared the recording match or did not mark the edit');

  perform public.publish_music_catalog_video(video,
    '{"title":"Provider","metadataVersion":4,"recordingChecked":false,"credits":[],"alternativeTitles":["New source alias"]}',null,false);
  perform pg_temp.assert_names((public.catalog_admin_list('songs','another title',0)->0->'song'->'alternativeTitles')
    = '["Second spelling","Another title"]', 'automatic refresh overwrote manual aliases');
  perform pg_temp.assert_names((public.catalog_submit_correction(actor,video,null,proposal,null,true)->>'status')
    = 'conflict', 'alias edit failed to protect against a stale proposal');
  proposal := jsonb_set(proposal,'{alternativeTitles}','[]');
  perform pg_temp.assert_names((public.catalog_submit_correction(actor,video,edited,proposal,null,true)->>'status')
    = 'published', 'could not clear the aliases');
  perform pg_temp.assert_names(public.catalog_admin_list('songs','new source alias',0) = '[]', 'cleared aliases were still searchable');
end;
$$;

select public.publish_music_catalog_artist_names('UC0123456789012345678901','Artist',
  'ed59bfd7-1c35-4115-91d7-52828ddb0b88',array['English name','Another name'],true);
select pg_temp.assert_names((public.catalog_admin_list('artists','english name',0)->0->'alternativeNames')
  = '["English name","Another name"]', 'artist aliases were not saved or searchable');
select public.catalog_admin_update('d94cc178-1922-4c8f-a485-ddd551a7b250','save-artist',
  '{"channelId":"UC0123456789012345678901","name":"Artist","musicbrainzId":"ed59bfd7-1c35-4115-91d7-52828ddb0b88","alternativeNames":["Manual Alias"]}');
select public.publish_music_catalog_artist_names('UC0123456789012345678901','New name',null,array['Auto alias'],false);
select pg_temp.assert_names((public.catalog_admin_list('artists','manual alias',0)->0->'alternativeNames') = '["Manual Alias"]'
  and public.catalog_admin_list('artists','auto alias',0) = '[]', 'automatic artist aliases replaced a manual edit');

insert into public.music_catalog_artists (id, musicbrainz_id, name) values
  ('316e5493-9c2d-4285-99d5-9541f224a919','ea65e0a1-5967-4e16-bc85-4be834830c87','MusicBrainz artist');
select public.catalog_admin_update('d94cc178-1922-4c8f-a485-ddd551a7b250','save-artist-aliases',
  '{"id":"316e5493-9c2d-4285-99d5-9541f224a919","alternativeNames":["Unlinked artist alias"]}');
select pg_temp.assert_names((public.catalog_admin_list('artists','unlinked artist alias',0)->0->'alternativeNames')
  = '["Unlinked artist alias"]', 'MusicBrainz-only artist aliases were not saved');

select public.publish_music_catalog_artist_names('UC0123456789012345678902','Second channel',
  'ed59bfd7-1c35-4115-91d7-52828ddb0b88',array['Second channel alias','Shared catalog alias'],true);
select public.publish_music_catalog_artist_names('UC0123456789012345678903','Unknown channel',
  null,array['Shared catalog alias'],true);
select public.catalog_admin_update('d94cc178-1922-4c8f-a485-ddd551a7b250','save-artist-aliases',
  jsonb_build_object('id', (select id from public.music_catalog_artists where musicbrainz_id = 'ed59bfd7-1c35-4115-91d7-52828ddb0b88'),
    'name', 'Shared artist', 'alternativeNames', jsonb_build_array('Shared catalog alias')));
select pg_temp.assert_names(jsonb_array_length(public.catalog_admin_list_artists('shared catalog alias',0)) = 2,
  'shared names should group by artist identity and preserve an unlinked channel');
select pg_temp.assert_names(jsonb_array_length(public.catalog_admin_list_artists('shared catalog alias',1)) = 1
  and public.catalog_admin_list_artists('shared catalog alias',2) = '[]',
  'artist search should paginate by identity');
select pg_temp.assert_names(jsonb_array_length(public.catalog_admin_list_artists('second channel',0)->0->'channels') = 2
  and public.catalog_admin_list_artists('second channel',0)->0->>'name' = 'Shared artist'
  and public.catalog_admin_list_artists('second channel',0)->0->'alternativeNames' = '["Shared catalog alias"]'
  and public.catalog_admin_list_artists('second channel',0)->0->'channels' @>
    '[{"channelId":"UC0123456789012345678901","alternativeNames":[]}]',
  'both channels should inherit the same name and aliases without channel overrides');
select pg_temp.assert_names(public.catalog_admin_list_artists('second channel alias',0) = '[]',
  'an excluded source alias should not appear in the shared artist search');
select pg_temp.assert_names((select count(*) = 2 and bool_and(row->'alternativeNames' = '["Shared catalog alias"]')
  from jsonb_array_elements(public.catalog_admin_list('artists','ed59bfd7-1c35-4115-91d7-52828ddb0b88',0)) row),
  'the flat artist list returned different aliases for the same artist');
select pg_temp.assert_names(public.catalog_admin_list_artists('unlinked artist alias',0)->0->'channels' = '[]',
  'a MusicBrainz-only artist should still be searchable');

reset role;
set local role anon;
select pg_temp.assert_names((select alternative_titles_override = array[]::text[] from public.music_catalog_songs
  where youtube_id = 'ALTSONG0001'), 'the public reader cannot see a cleared list');
select pg_temp.assert_names((select count(*) = 2 and bool_and(c.alternative_names_override is null
    and a.name = 'Shared artist' and a.alternative_names = array['Shared catalog alias'])
  from public.music_catalog_artist_channels c join public.music_catalog_artists a on c.artist_id = a.id
  where c.youtube_id in ('UC0123456789012345678901','UC0123456789012345678902')),
  'the public reader cannot see the same artist name and aliases from both channels');
select pg_temp.assert_names(not has_column_privilege('authenticated','public.music_catalog_artist_channels','alternative_names_override','update')
  and not has_function_privilege('authenticated','public.publish_music_catalog_artist_names(text,text,uuid,text[],boolean)','execute')
  and not has_function_privilege('authenticated','public.catalog_admin_list_artists(text,integer)','execute')
  and not has_function_privilege('anon','public.catalog_admin_list_artists(text,integer)','execute'),
  'an app client can bypass the artist alias workflow');
reset role;
select 'PASS: alternative names, review, search, automatic refresh, and read permissions' as result;
rollback;
