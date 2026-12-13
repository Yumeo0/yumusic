import { FunctionsHttpError } from "@supabase/supabase-js";
import { supabase } from "../sync/client";
import {
	getYouTubeSyncAccount,
	syncSessionToken,
} from "../sync/youtube-account";
import { LruCache } from "../utils/lru-cache";
import { JAPANESE_CHARACTER_EP_TITLE } from "../utils/title";
import type { WrappedHighlight } from "../wrapped/highlights";
import { isVideoId } from "../youtube/youtube.utils";
import {
	type CatalogRetryStage,
	trackCatalogActivity,
} from "./catalog-activity";
import {
	type CatalogArtistNameEntry,
	type CatalogArtistNameType,
	type CatalogMusicBrainzAlias,
	type CatalogTitleEntry,
	type CatalogTitleType,
	catalogAliases,
	catalogEntryValues,
	mergeCatalogNameEntries,
	musicBrainzAliasesToNameEntries,
	normalizeCatalogLanguage,
	readCatalogArtistNameType,
	readCatalogNameEntries,
	readCatalogTitleType,
	readMusicBrainzAliases,
	withoutYouTubeTopicAliases,
} from "./catalog-aliases";
import {
	collectCatalogArtist,
	collectCatalogSources,
	collectCatalogVideo,
} from "./catalog-collector";
import {
	CATALOG_METADATA_VERSION,
	CATALOG_RECORDING_CREDIT_VERSION,
	CATALOG_RECORDING_MATCH_VERSION,
	shouldCheckCatalogMatch,
	shouldRetryCatalogRecording,
	uncheckedReleaseCredit,
	unresolvedCatalogArtistChannel,
} from "./catalog-policy";
import { mbid } from "./musicbrainz";
import { readSongArtistRole, type SongArtistRole } from "./song-artist-role";
import {
	readSongClassification,
	readSongTitleMetadata,
	type SongClassification,
	type SongTitleMetadata,
} from "./song-title-metadata";

export {
	CATALOG_METADATA_VERSION,
	shouldCheckCatalogMatch,
} from "./catalog-policy";

export type CatalogCredit = {
	name: string;
	canonicalName?: string;
	artistId?: string;
	nameLanguage?: string;
	nameType?: CatalogArtistNameType;
	alternativeNameEntries?: CatalogArtistNameEntry[];
	alternativeNames?: string[];
	musicbrainzAliases?: CatalogMusicBrainzAlias[];
	role?: SongArtistRole;
	youtubeId?: string;
	channelFromArtist?: boolean;
	musicbrainzId?: string;
	musicbrainzIdFromChannel?: boolean;
};

export type CatalogTrack = {
	videoId: string;
	title: string;
	titleLanguage?: string;
	titleType?: CatalogTitleType;
	alternativeTitleEntries?: CatalogTitleEntry[];
	alternativeTitles?: string[];
	musicbrainzAliases?: CatalogMusicBrainzAlias[];
	aliasesPending?: boolean;
	artistChannelsPending?: boolean;
	artistCredit: string;
	metadataVersion?: number;
	upload?: boolean;
	recording?: string;
	recordingStatus?: "matched" | "ambiguous" | "no_match";
	recordingCheckedAt?: string;
	verifiedAt?: string;
	editedAt?: string;
	titleMetadata?: SongTitleMetadata;
	classificationOverride?: SongClassification;
	artist?: CatalogCredit;
	credits: CatalogCredit[];
	highlight?: WrappedHighlight;
};

export type CatalogArtist = {
	channelId: string;
	editedAt?: string;
	name?: string;
	artistId?: string;
	nameLanguage?: string;
	nameType?: CatalogArtistNameType;
	alternativeNameEntries?: CatalogArtistNameEntry[];
	alternativeNames?: string[];
	musicbrainzAliases?: CatalogMusicBrainzAlias[];
	aliasesPending?: boolean;
	musicbrainzId?: string;
	verifiedAt?: string;
	checkedAt?: string;
};

type NameRow = {
	name_language?: string | null;
	name_type?: string | null;
	alternative_name_entries?: unknown;
	edited_at?: string | null;
};
type ArtistRow = NameRow & {
	id?: string;
	name: string;
	musicbrainz_id: string | null;
	alternative_names: string[] | null;
	musicbrainz_aliases?: unknown;
};
type CreditChannelRow = NameRow & {
	alternative_name_entries_override?: unknown;
	youtube_id: string;
	name: string;
	verified_at: string | null;
	alternative_names: string[] | null;
	alternative_names_override: string[] | null;
};
type CreditArtistRow = ArtistRow & {
	youtube_checked_at: string | null;
	youtube_check_version: number | null;
	music_catalog_artist_channels: CreditChannelRow[];
};
type ChannelRow = CreditChannelRow & {
	checked_at: string | null;
	music_catalog_artists: ArtistRow | null;
};
type TrackRow = {
	title_type?: string | null;
	title_language?: string | null;
	alternative_title_entries?: unknown;
	alternative_title_entries_override?: unknown;
	youtube_id: string;
	title: string;
	alternative_titles: string[] | null;
	alternative_titles_override: string[] | null;
	artist_credit: string;
	metadata_version: number | null;
	upload: boolean | null;
	recording_mbid: string | null;
	recording_aliases?: { recordingMbid?: string; aliases?: unknown } | null;
	recording_status: string | null;
	recording_checked_at: string | null;
	verified_at: string | null;
	edited_at: string | null;
	title_metadata: unknown;
	classification_override: unknown;
	music_catalog_artists:
		| (CreditArtistRow & { youtube_id: string | null })
		| null;
	music_catalog_song_credits: Array<{
		position: number;
		credited_name: string;
		channel_id: string | null;
		role: string | null;
		music_catalog_artists: CreditArtistRow | null;
		catalog_credit_channel_artist?: CreditArtistRow | null;
	}>;
	music_catalog_highlights?: Array<{
		duration_ms: number;
		start_ms: number;
		end_ms: number;
		label: WrappedHighlight["label"];
	}>;
};

const nameColumns =
	",name_language,name_type,alternative_name_entries,edited_at";
const channelNameColumns = `${nameColumns},alternative_name_entries_override`;
const titleColumns =
	",title_language,title_type,alternative_title_entries,alternative_title_entries_override";
const artistColumns = `id,name,musicbrainz_id,alternative_names,musicbrainz_aliases${nameColumns}`;
const creditChannels = `music_catalog_artist_channels(youtube_id,name,verified_at,alternative_names,alternative_names_override${channelNameColumns})`;
const creditArtistColumns = `${artistColumns},youtube_checked_at,youtube_check_version,${creditChannels}`;
const trackColumns = `youtube_id,title${titleColumns},alternative_titles,alternative_titles_override,artist_credit,metadata_version,upload,recording_mbid,recording_aliases,recording_status,recording_checked_at,verified_at,edited_at,title_metadata,classification_override,music_catalog_artists(youtube_id,${creditArtistColumns}),music_catalog_song_credits(position,credited_name,channel_id,role,music_catalog_artists(${creditArtistColumns}),catalog_credit_channel_artist(${creditArtistColumns}))`;
const highlightColumns =
	"music_catalog_highlights(duration_ms,start_ms,end_ms,label)";
const channelColumns = `youtube_id,name,checked_at,verified_at,alternative_names,alternative_names_override${channelNameColumns}`;
const channelArtistColumns = `(${artistColumns})`;
const channelIdPattern = /^UC[A-Za-z0-9_-]{22}$/;
const batchSize = 60;
const hitMs = 5 * 60_000;
const missMs = 30_000;
let aliasColumnsAvailable = true;
let structuredColumnsAvailable = true;

async function selectCatalogRows<
	T extends { error: { code?: string; message: string } | null },
>(columns: string, select: (columns: string) => PromiseLike<T>) {
	// Either migration may be missing. Retry each group at most once.
	for (;;) {
		if (!structuredColumnsAvailable)
			columns = columns
				.replaceAll(channelNameColumns, "")
				.replaceAll(nameColumns, "")
				.replaceAll(titleColumns, "");
		if (!aliasColumnsAvailable)
			columns = columns
				.replaceAll(",musicbrainz_aliases", "")
				.replace(",recording_aliases", "");
		const result = await select(columns);
		const { error } = result;
		if (error?.code === "42703") {
			if (
				/\b(?:musicbrainz_aliases|recording_aliases)\b/.test(error.message) &&
				/,musicbrainz_aliases|,recording_aliases/.test(columns)
			) {
				aliasColumnsAvailable = false;
				continue;
			}
			if (
				/\b(?:(?:title|name)_(?:language|type)|alternative_(?:title|name)_entries(?:_override)?|edited_at)\b/.test(
					error.message,
				) &&
				(columns.includes(nameColumns) || columns.includes(titleColumns))
			) {
				structuredColumnsAvailable = false;
				continue;
			}
		}
		return result;
	}
}

export function isCatalogChannelId(
	value: string | null | undefined,
): value is string {
	return !!value && channelIdPattern.test(value);
}

export function catalogCreditChannel(
	creditedName: string,
	channelId: string | null,
	artistChannels: CreditChannelRow[] = [],
): string | undefined {
	if (isCatalogChannelId(channelId)) return channelId;
	const verified = artistChannels.filter(
		(channel) => channel.verified_at && isCatalogChannelId(channel.youtube_id),
	);
	if (verified.length === 1) return verified[0].youtube_id;

	const key = (name: string) => name.trim().normalize("NFC").toLowerCase();
	const wanted = key(creditedName);
	const matches = verified.filter((channel) =>
		[channel.name, ...artistNames(null, channel).alternativeNames].some(
			(name) => key(name) === wanted,
		),
	);
	return matches.length === 1 ? matches[0].youtube_id : undefined;
}

export function catalogCreditAliases(artist: ArtistRow | null) {
	if (!artist) return;
	return catalogAliases(artist.alternative_names ?? [], artist.name);
}

function artistNames(identity: ArtistRow | null, channel?: CreditChannelRow) {
	const name = identity?.name ?? channel?.name ?? "";
	const musicbrainzAliases = readMusicBrainzAliases(
		identity?.musicbrainz_aliases,
		"artist",
	);
	const structured = readCatalogNameEntries(
		identity?.alternative_name_entries,
		"artist",
	);
	const override = readCatalogNameEntries(
		channel?.alternative_name_entries_override,
		"artist",
	);
	const legacyChannel =
		channel?.alternative_names_override ??
		withoutYouTubeTopicAliases(channel?.alternative_names ?? [], channel?.name);
	// A correction can intentionally clear the list. Never refill it with automatic aliases.
	const edited = !!identity?.edited_at;
	const channelEntries =
		override ??
		(channel?.alternative_names_override
			? undefined
			: readCatalogNameEntries(channel?.alternative_name_entries, "artist"));
	const alternativeNameEntries = mergeCatalogNameEntries(
		[
			structured,
			edited ? undefined : channelEntries,
			edited
				? undefined
				: musicBrainzAliasesToNameEntries(
						musicbrainzAliases ?? [],
						"artist",
						name,
					),
		],
		identity?.alternative_names ?? (edited || override ? [] : legacyChannel),
		name,
	);
	const sameName = channel?.name === name;
	return {
		artistId: identity?.id,
		nameType: readCatalogArtistNameType(
			identity?.name_type ?? (sameName && channel?.name_type),
		),
		nameLanguage: normalizeCatalogLanguage(
			identity?.name_language ?? (sameName && channel?.name_language),
		),
		alternativeNameEntries,
		alternativeNames: catalogEntryValues(
			alternativeNameEntries.filter((entry) => entry.type !== "legal"),
			name,
		),
		musicbrainzAliases,
	};
}

function creditNames(artist: CreditArtistRow | null, channelId?: string) {
	return artistNames(
		artist,
		artist?.music_catalog_artist_channels?.find(
			(channel) => channel.youtube_id === channelId,
		),
	);
}

function batches(values: string[]) {
	const unique = [...new Set(values)];
	const result: string[][] = [];
	for (let index = 0; index < unique.length; index += batchSize)
		result.push(unique.slice(index, index + batchSize));
	return result;
}

function readTrack(row: TrackRow): CatalogTrack {
	const primary = row.music_catalog_artists;
	const legacyChannel = primary
		? catalogCreditChannel(
				primary.name,
				primary.youtube_id,
				primary.music_catalog_artist_channels,
			)
		: undefined;
	const legacyArtist = primary && {
		name: primary.name,
		canonicalName: primary.name,
		youtubeId: legacyChannel,
		...creditNames(primary, legacyChannel),
		musicbrainzId: mbid(primary.musicbrainz_id),
	};
	const credits = [...row.music_catalog_song_credits]
		.sort((a, b) => a.position - b.position)
		.map(
			({
				credited_name,
				channel_id,
				role,
				music_catalog_artists: credited,
				catalog_credit_channel_artist: channelArtist,
			}) => {
				const directMbid = mbid(credited?.musicbrainz_id);
				const channelMbid = mbid(channelArtist?.musicbrainz_id);
				const artist =
					!credited || (!directMbid && channelMbid)
						? (channelArtist ?? null)
						: credited;
				const youtubeId = catalogCreditChannel(
					credited_name,
					channel_id,
					artist?.music_catalog_artist_channels,
				);
				return {
					name: credited_name,
					canonicalName: artist?.name,
					...creditNames(artist, youtubeId),
					role: readSongArtistRole(role),
					youtubeId,
					channelFromArtist: !!youtubeId && youtubeId !== channel_id,
					musicbrainzId: directMbid ?? channelMbid,
					...(!directMbid && channelMbid && { musicbrainzIdFromChannel: true }),
				};
			},
		);
	const highlight = row.music_catalog_highlights?.[0];
	const titleMetadata = readSongTitleMetadata(row.title_metadata);
	const musicbrainzAliases =
		row.recording_mbid &&
		row.recording_aliases?.recordingMbid === row.recording_mbid
			? readMusicBrainzAliases(row.recording_aliases.aliases, "recording")
			: undefined;
	const override = readCatalogNameEntries(
		row.alternative_title_entries_override,
		"title",
	);
	const alternativeTitleEntries = mergeCatalogNameEntries(
		override || row.alternative_titles_override
			? [override]
			: [
					readCatalogNameEntries(row.alternative_title_entries, "title"),
					musicBrainzAliasesToNameEntries(
						musicbrainzAliases ?? [],
						"title",
						row.title,
					),
				],
		row.alternative_titles_override ??
			(override ? [] : (row.alternative_titles ?? [])),
		row.title,
	);
	return {
		videoId: row.youtube_id,
		title: row.title,
		titleLanguage: normalizeCatalogLanguage(row.title_language),
		titleType: readCatalogTitleType(row.title_type),
		alternativeTitleEntries,
		alternativeTitles: catalogEntryValues(alternativeTitleEntries, row.title),
		aliasesPending: !(
			override ??
			row.alternative_titles_override ??
			row.alternative_title_entries ??
			row.alternative_titles
		),
		artistChannelsPending: row.music_catalog_song_credits.some(
			({ credited_name, channel_id, music_catalog_artists }) =>
				unresolvedCatalogArtistChannel(music_catalog_artists) ||
				(!row.edited_at &&
					row.upload === false &&
					uncheckedReleaseCredit(
						credited_name,
						channel_id,
						music_catalog_artists?.musicbrainz_id,
						titleMetadata?.checkedArtistCredits,
					)),
		),
		artistCredit: row.artist_credit,
		metadataVersion: row.metadata_version ?? undefined,
		upload: row.upload ?? undefined,
		recording: mbid(row.recording_mbid),
		musicbrainzAliases,
		recordingStatus:
			row.recording_status === "matched" ||
			row.recording_status === "ambiguous" ||
			row.recording_status === "no_match"
				? row.recording_status
				: undefined,
		recordingCheckedAt: row.recording_checked_at ?? undefined,
		verifiedAt: row.verified_at ?? undefined,
		editedAt: row.edited_at ?? undefined,
		titleMetadata,
		classificationOverride: readSongClassification(row.classification_override),
		artist: credits[0] ?? legacyArtist ?? undefined,
		credits: credits.length ? credits : legacyArtist ? [legacyArtist] : [],
		highlight: highlight && {
			startMs: highlight.start_ms,
			endMs: highlight.end_ms,
			durationMs: highlight.duration_ms,
			label: highlight.label,
		},
	};
}

type Cached<T> = { value: T | null; expires: number };
const tracks = new LruCache<string, Cached<CatalogTrack> & { request: number }>(
	5_000,
);
let trackRequest = 0;
const artists = new LruCache<string, Cached<CatalogArtist>>(256);
const pendingTracks = new Map<string, Promise<CatalogTrack | null>>();
const pendingArtists = new Map<string, Promise<CatalogArtist | null>>();
const trackListeners = new Map<string, Set<() => void>>();
const artistListeners = new Map<string, Set<() => void>>();

export function cachedCatalogArtist(
	channelId: string,
): CatalogArtist | undefined {
	return artists.get(channelId)?.value ?? undefined;
}

export function watchCatalogArtist(channelId: string, listener: () => void) {
	const listeners = artistListeners.get(channelId) ?? new Set();
	listeners.add(listener);
	artistListeners.set(channelId, listeners);
	return () => {
		listeners.delete(listener);
		if (!listeners.size) artistListeners.delete(channelId);
	};
}

function rememberArtist(channelId: string, artist: CatalogArtist | null) {
	const prior = cachedCatalogArtist(channelId);
	if (prior && artist && JSON.stringify(prior) === JSON.stringify(artist)) {
		remember(artists, channelId, prior);
		return;
	}
	remember(artists, channelId, artist);
	if (prior || artist)
		for (const listener of artistListeners.get(channelId) ?? []) listener();
}

export function cachedCatalogTrack(videoId: string): CatalogTrack | undefined {
	return tracks.get(videoId)?.value ?? undefined;
}

export function watchCatalogTrack(videoId: string, listener: () => void) {
	const listeners = trackListeners.get(videoId) ?? new Set();
	listeners.add(listener);
	trackListeners.set(videoId, listeners);
	return () => {
		listeners.delete(listener);
		if (!listeners.size) trackListeners.delete(videoId);
	};
}

function rememberTrack(
	videoId: string,
	track: CatalogTrack | null,
	request: number,
) {
	const prior = tracks.get(videoId);
	if (prior && prior.request > request) return prior.value;
	if (
		prior?.value &&
		track &&
		JSON.stringify(prior.value) === JSON.stringify(track)
	) {
		tracks.set(videoId, {
			value: prior.value,
			expires: Date.now() + hitMs,
			request,
		});
		return prior.value;
	}
	tracks.set(videoId, {
		value: track,
		expires: Date.now() + (track ? hitMs : missMs),
		request,
	});
	if (prior?.value || track)
		for (const listener of trackListeners.get(videoId) ?? []) listener();
	return track;
}

export function isPublishedCatalogTrack(
	track: CatalogTrack | null | undefined,
): track is CatalogTrack {
	return (
		!!track &&
		(!!track.editedAt || track.metadataVersion === CATALOG_METADATA_VERSION)
	);
}

export function catalogSongPending(track: CatalogTrack | null | undefined) {
	return (
		!isPublishedCatalogTrack(track) || (!track.editedAt && !track.titleMetadata)
	);
}

export function catalogNeedsEnrichment(track: CatalogTrack | null | undefined) {
	const aliasesPending =
		aliasColumnsAvailable &&
		track &&
		((track.recording && !track.musicbrainzAliases) ||
			track.credits.some(
				({ musicbrainzId, musicbrainzAliases }) =>
					musicbrainzId && !musicbrainzAliases,
			));
	if (track?.editedAt) return !!(track.artistChannelsPending || aliasesPending);
	return (
		!track?.titleMetadata ||
		track.aliasesPending ||
		aliasesPending ||
		track.artistChannelsPending ||
		catalogRecordingNeedsEnrichment(track)
	);
}

export function catalogRecordingNeedsEnrichment(
	track: CatalogTrack | undefined,
) {
	const episode =
		!track?.recording &&
		track?.titleMetadata?.sourceTitle.match(JAPANESE_CHARACTER_EP_TITLE);
	return (
		!track?.editedAt &&
		(track?.metadataVersion !== CATALOG_METADATA_VERSION ||
			track.titleMetadata?.recordingCreditVersion !==
				CATALOG_RECORDING_CREDIT_VERSION ||
			track.titleMetadata?.recordingMatchVersion !==
				CATALOG_RECORDING_MATCH_VERSION ||
			!track.recordingCheckedAt ||
			!!(
				episode && episode[1].trim() === track.titleMetadata.titles.original
			) ||
			(!track.recording &&
				shouldRetryCatalogRecording(
					track.recordingCheckedAt,
					track.titleMetadata.recordingMatchVersion,
				)))
	);
}

export function catalogArtistNeedsEnrichment(
	artist: CatalogArtist | null | undefined,
) {
	return (
		artist?.aliasesPending ||
		(aliasColumnsAvailable &&
			!!artist?.musicbrainzId &&
			!artist.musicbrainzAliases) ||
		((!artist?.musicbrainzId || !artist.checkedAt) &&
			shouldCheckCatalogMatch(artist?.checkedAt))
	);
}

export async function refreshCatalogTrack(videoId: string) {
	if (!isVideoId(videoId)) return null;
	return queryTracks("youtube_id", [videoId], AbortSignal.timeout(3_000)).then(
		([track]) => track ?? null,
		() => cachedCatalogTrack(videoId) ?? null,
	);
}

export async function refreshCatalogArtist({
	channelId,
	musicbrainzId,
}: {
	channelId?: string;
	musicbrainzId?: string;
}) {
	const videoIds: string[] = [];
	for (const [videoId, entry] of tracks) {
		if (
			!entry.value?.credits.some(
				(credit) =>
					(channelId && credit.youtubeId === channelId) ||
					(musicbrainzId && credit.musicbrainzId === musicbrainzId),
			)
		)
			continue;
		entry.expires = 0;
		if (trackListeners.has(videoId)) videoIds.push(videoId);
	}
	await Promise.all([
		lookupCatalogArtists({
			channelIds: channelId ? [channelId] : [],
			musicbrainzIds: musicbrainzId ? [musicbrainzId] : [],
			refresh: true,
		}),
		lookupCatalogTracks({ videoIds, refresh: true }),
	]);
}

function remember<T>(
	cache: LruCache<string, Cached<T>>,
	key: string,
	value: T | null,
) {
	cache.set(key, { value, expires: Date.now() + (value ? hitMs : missMs) });
}

async function queryTracks(
	column: "youtube_id" | "recording_mbid",
	ids: string[],
	signal: AbortSignal,
	analyzer?: string,
) {
	const request = ++trackRequest;
	const { data, error } = await trackCatalogActivity(
		column === "youtube_id" ? ids : [],
		"supabase",
		() =>
			selectCatalogRows(
				analyzer ? `${trackColumns},${highlightColumns}` : trackColumns,
				(columns) => {
					let query = supabase
						.from("music_catalog_songs")
						.select(columns)
						.in(column, ids);
					if (analyzer)
						query = query.eq("music_catalog_highlights.analyzer", analyzer);
					return query
						.abortSignal(signal)
						.overrideTypes<TrackRow[], { merge: false }>();
				},
			),
	);
	if (error) throw error;
	const found = (data ?? [])
		.filter(({ youtube_id }) => isVideoId(youtube_id))
		.map(readTrack);
	const foundIds = new Set(found.map(({ videoId }) => videoId));
	const tracks = found.flatMap((track) => {
		const published = rememberTrack(
			track.videoId,
			{ ...track, highlight: undefined },
			request,
		);
		return published ? [{ ...published, highlight: track.highlight }] : [];
	});
	if (column === "youtube_id") {
		for (const id of ids) {
			if (foundIds.has(id)) continue;
			const published = rememberTrack(id, null, request);
			if (published) tracks.push({ ...published, highlight: undefined });
		}
	}
	return tracks;
}

export async function lookupCatalogTracks(
	{
		videoIds = [],
		recordingIds = [],
		analyzer,
		refresh,
	}: {
		videoIds?: string[];
		recordingIds?: string[];
		analyzer?: string;
		refresh?: boolean;
	},
	signal?: AbortSignal,
): Promise<CatalogTrack[]> {
	const timeout = AbortSignal.timeout(analyzer ? 6_000 : 1_500);
	const budget = signal ? AbortSignal.any([signal, timeout]) : timeout;
	const found = new Map<string, CatalogTrack>();
	const uncached = videoIds.filter(isVideoId).filter((id) => {
		if (analyzer || refresh) return true;
		const cached = tracks.get(id);
		if (!cached || cached.expires <= Date.now()) return true;
		if (cached.value) found.set(id, cached.value);
		return false;
	});
	const results = await Promise.allSettled([
		...batches(uncached).map((ids) =>
			queryTracks("youtube_id", ids, budget, analyzer),
		),
		...batches(recordingIds.flatMap((id) => mbid(id) ?? [])).map((ids) =>
			queryTracks("recording_mbid", ids, budget, analyzer),
		),
	]);
	signal?.throwIfAborted();
	for (const result of results) {
		if (result.status === "fulfilled") {
			for (const track of result.value) found.set(track.videoId, track);
		}
	}
	return [...found.values()];
}

/** A recording may have several distinct videos. Resolve the exact video here. */
export async function getCatalogTrack(
	videoId: string,
): Promise<CatalogTrack | null> {
	if (!isVideoId(videoId)) return null;
	const cached = tracks.get(videoId);
	if (cached && cached.expires > Date.now()) return cached.value;
	const inFlight = pendingTracks.get(videoId);
	if (inFlight) return inFlight;
	const request = queryTracks(
		"youtube_id",
		[videoId],
		AbortSignal.timeout(1_500),
	)
		.then(
			([track]) => track ?? null,
			() => null,
		)
		.finally(() => pendingTracks.delete(videoId));
	pendingTracks.set(videoId, request);
	return request;
}

async function queryArtists(
	column: "youtube_id" | "music_catalog_artists.musicbrainz_id",
	ids: string[],
	signal: AbortSignal,
) {
	const artistJoin =
		column === "youtube_id"
			? "music_catalog_artists"
			: "music_catalog_artists!inner";
	const { data, error } = await selectCatalogRows(
		`${channelColumns},${artistJoin}${channelArtistColumns}`,
		(columns) =>
			supabase
				.from("music_catalog_artist_channels")
				.select(columns)
				.in(column, ids)
				.abortSignal(signal)
				.overrideTypes<ChannelRow[], { merge: false }>(),
	);
	if (error) throw error;
	const found = (data ?? [])
		.filter(({ youtube_id }) => isCatalogChannelId(youtube_id))
		.map((row) => {
			const identity = row.music_catalog_artists;
			const name = identity?.name ?? row.name;
			return {
				channelId: row.youtube_id,
				name,
				...artistNames(identity, row),
				editedAt: identity?.edited_at ?? row.edited_at ?? undefined,
				aliasesPending: !(
					row.alternative_name_entries_override ??
					row.alternative_names_override ??
					row.alternative_name_entries ??
					row.alternative_names
				),
				musicbrainzId: mbid(identity?.musicbrainz_id),
				checkedAt: row.checked_at ?? undefined,
				verifiedAt: row.verified_at ?? undefined,
			};
		});
	const foundIds = new Set(found.map(({ channelId }) => channelId));
	for (const artist of found) rememberArtist(artist.channelId, artist);
	if (column === "youtube_id") {
		for (const id of ids) if (!foundIds.has(id)) rememberArtist(id, null);
	}
	return found;
}

export async function lookupCatalogArtists(
	{
		channelIds = [],
		musicbrainzIds = [],
		refresh,
	}: { channelIds?: string[]; musicbrainzIds?: string[]; refresh?: boolean },
	signal?: AbortSignal,
): Promise<CatalogArtist[]> {
	const timeout = AbortSignal.timeout(2_000);
	const budget = signal ? AbortSignal.any([signal, timeout]) : timeout;
	const found = new Map<string, CatalogArtist>();
	const uncached = channelIds.filter(isCatalogChannelId).filter((id) => {
		if (refresh) return true;
		const cached = artists.get(id);
		if (!cached || cached.expires <= Date.now()) return true;
		if (cached.value) found.set(id, cached.value);
		return false;
	});
	const results = await Promise.allSettled([
		...batches(uncached).map((ids) => queryArtists("youtube_id", ids, budget)),
		...batches(musicbrainzIds.flatMap((id) => mbid(id) ?? [])).map((ids) =>
			queryArtists("music_catalog_artists.musicbrainz_id", ids, budget),
		),
	]);
	signal?.throwIfAborted();
	for (const result of results) {
		if (result.status === "fulfilled") {
			for (const artist of result.value) found.set(artist.channelId, artist);
		}
	}
	return [...found.values()];
}

/** Catalog identities may exist before a YouTube channel has been linked. */
export async function getCatalogArtistById(
	artistId: string,
	signal?: AbortSignal,
) {
	const { data, error } = await selectCatalogRows(
		`youtube_id,${creditArtistColumns}`,
		(columns) =>
			supabase
				.from("music_catalog_artists")
				.select(columns)
				.eq("id", artistId)
				.abortSignal(signal ?? AbortSignal.timeout(2000))
				.maybeSingle()
				.overrideTypes<
					CreditArtistRow & { youtube_id: string | null },
					{ merge: false }
				>(),
	);
	signal?.throwIfAborted();
	if (error || !data) return null;
	const channelId = catalogCreditChannel(
		data.name,
		data.youtube_id,
		data.music_catalog_artist_channels,
	);
	return {
		...creditNames(data, channelId),
		name: data.name,
		channelId,
		musicbrainzId: mbid(data.musicbrainz_id),
		editedAt: data.edited_at ?? undefined,
	};
}

export async function getCatalogArtist(
	channelId: string,
): Promise<CatalogArtist | null> {
	if (!isCatalogChannelId(channelId)) return null;
	const cached = artists.get(channelId);
	if (cached && cached.expires > Date.now()) return cached.value;
	const inFlight = pendingArtists.get(channelId);
	if (inFlight) return inFlight;
	const request = queryArtists(
		"youtube_id",
		[channelId],
		AbortSignal.timeout(2_000),
	)
		.then(
			([artist]) => artist ?? null,
			() => null,
		)
		.finally(() => pendingArtists.delete(channelId));
	pendingArtists.set(channelId, request);
	return request;
}

export const CATALOG_PLAYBACK_RETRY_MS = 4_000;
let publicationPausedUntil = 0;

export function catalogContributionResumeAt() {
	return publicationPausedUntil;
}

type ContributionStatus = "accepted" | "cached" | "unavailable" | "pending";
type VideoContributionResult =
	| Exclude<ContributionStatus, "pending">
	| {
			retry: CatalogRetryStage;
	  };
export type CatalogBrowseTarget =
	| { videoId: string; playback?: true }
	| { channelId: string };

async function catalogContributionToken(owner?: string, signal?: AbortSignal) {
	if (getYouTubeSyncAccount().status !== "ready" || signal?.aborted) return;
	const {
		data: { session },
		error,
	} = await supabase.auth.getSession();
	if (error || !session) return;
	return syncSessionToken(owner ?? session.user.id, session);
}

async function publishCatalog<T>(
	body: object,
	videoIds: string[],
	owner?: string,
	signal?: AbortSignal,
): Promise<T | "paused" | undefined> {
	if (Date.now() < catalogContributionResumeAt()) return "paused";
	const token = await catalogContributionToken(owner, signal);
	if (!token || signal?.aborted) return;
	const { data, error } = await trackCatalogActivity(videoIds, "catalog", () =>
		supabase.functions.invoke<T>("music-catalog", {
			body,
			headers: { Authorization: `Bearer ${token}` },
			timeout: 18_000,
			signal,
		}),
	);
	if (error instanceof FunctionsHttpError && error.context.status === 429) {
		const retryAfter = Number(error.context.headers.get("Retry-After"));
		publicationPausedUntil =
			Date.now() +
			(Number.isFinite(retryAfter) && retryAfter > 0
				? Math.min(retryAfter, 86_400) * 1_000
				: 60_000);
		return "paused";
	}
	return error ? undefined : (data ?? undefined);
}

export async function contributeCatalogVideoSources(
	videoIds: string[],
	owner?: string,
	signal?: AbortSignal,
) {
	if (Date.now() < catalogContributionResumeAt()) return "paused" as const;
	if (!(await catalogContributionToken(owner, signal)))
		return new Map<string, VideoContributionResult>(
			videoIds.map((videoId) => [videoId, { retry: "account" }]),
		);
	const prior = new Map(videoIds.map((id) => [id, cachedCatalogTrack(id)]));
	const sources = await collectCatalogSources(videoIds);
	const statuses = new Map<string, VideoContributionResult>();
	for (const [index, result] of sources.entries()) {
		if (signal?.aborted) break;
		const videoId = videoIds[index];
		if (result.status === "rejected") {
			statuses.set(videoId, { retry: "youtube" });
			continue;
		}
		if (!result.value) {
			statuses.set(videoId, "unavailable");
			continue;
		}
		const snapshot = await collectCatalogVideo(
			result.value,
			prior.get(videoId),
		).catch(() => undefined);
		if (!snapshot) {
			statuses.set(videoId, { retry: "musicbrainz" });
			continue;
		}
		try {
			const published = await publishCatalog<{
				items: { videoId: string; status: ContributionStatus }[];
			}>({ videos: [snapshot] }, [videoId], owner, signal);
			if (published === "paused") return published;
			const status =
				published?.items.find((item) => item.videoId === videoId)?.status ??
				"pending";
			if (status === "accepted" || status === "cached") {
				const refreshed = await refreshCatalogTrack(videoId);
				if (status === "cached" && catalogNeedsEnrichment(refreshed)) {
					statuses.set(videoId, { retry: "supabase" });
					continue;
				}
			}
			statuses.set(
				videoId,
				status === "pending" ? { retry: "catalog" } : status,
			);
		} catch {
			statuses.set(videoId, { retry: "catalog" });
		}
	}
	return statuses;
}

export async function contributeCatalogBrowseTarget(
	target: CatalogBrowseTarget,
	owner: string,
	signal: AbortSignal,
) {
	if ("videoId" in target) {
		const result = await contributeCatalogVideoSources(
			[target.videoId],
			owner,
			signal,
		);
		return result === "paused"
			? result
			: (result.get(target.videoId) ?? "pending");
	}
	return publishCatalogArtist(target.channelId, owner, signal);
}

export async function contributeCatalogVideo(
	videoId: string,
	highlight?: WrappedHighlight & { analyzer: string },
	signal?: AbortSignal,
	owner?: string,
): Promise<void> {
	if (!isVideoId(videoId)) return;
	if (!highlight || !isPublishedCatalogTrack(await getCatalogTrack(videoId)))
		await contributeCatalogVideoSources([videoId], owner, signal);
	if (highlight && !signal?.aborted)
		await publishCatalog({ videoId, highlight }, [], owner, signal);
}

async function publishCatalogArtist(
	channelId: string,
	owner?: string,
	signal?: AbortSignal,
) {
	if (Date.now() < catalogContributionResumeAt()) return "paused" as const;
	if (!(await catalogContributionToken(owner, signal)))
		return "pending" as const;
	const profile = await collectCatalogArtist(
		channelId,
		cachedCatalogArtist(channelId)?.musicbrainzId,
	);
	if (!profile) return "unavailable" as const;
	const result = await publishCatalog<{ status: ContributionStatus }>(
		{ artist: profile },
		[],
		owner,
		signal,
	);
	if (result === "paused") return result;
	if (result?.status === "accepted") await refreshCatalogArtist({ channelId });
	return result?.status ?? "pending";
}

export async function contributeCatalogArtist(
	channelId: string,
): Promise<void> {
	if (isCatalogChannelId(channelId))
		await publishCatalogArtist(channelId).catch(() => undefined);
}
