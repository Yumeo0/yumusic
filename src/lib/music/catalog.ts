import { FunctionsHttpError } from "@supabase/supabase-js";
import { supabase } from "../sync/client";
import {
	getYouTubeSyncAccount,
	syncSessionToken,
} from "../sync/youtube-account";
import { LruCache } from "../utils/lru-cache";
import type { WrappedHighlight } from "../wrapped/highlights";
import { isVideoId } from "../youtube/youtube.utils";
import { catalogAliases, withoutYouTubeTopicAliases } from "./catalog-aliases";
import {
	CATALOG_METADATA_VERSION,
	CATALOG_RECORDING_CREDIT_VERSION,
	shouldCheckCatalogMatch,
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
	alternativeNames?: string[];
	role?: SongArtistRole;
	youtubeId?: string;
	channelFromArtist?: boolean;
	musicbrainzId?: string;
};

export type CatalogTrack = {
	videoId: string;
	title: string;
	alternativeTitles?: string[];
	aliasesPending?: boolean;
	artistChannelsPending?: boolean;
	artistCredit: string;
	metadataVersion?: number;
	upload?: boolean;
	recording?: string;
	recordingCheckedAt?: string;
	editedAt?: string;
	titleMetadata?: SongTitleMetadata;
	classificationOverride?: SongClassification;
	artist?: CatalogCredit;
	credits: CatalogCredit[];
	highlight?: WrappedHighlight;
};

type CatalogArtist = {
	channelId: string;
	name?: string;
	alternativeNames?: string[];
	aliasesPending?: boolean;
	musicbrainzId?: string;
	checkedAt?: string;
};

type ArtistRow = {
	name: string;
	musicbrainz_id: string | null;
	alternative_names: string[] | null;
};
type CreditChannelRow = {
	youtube_id: string;
	name: string;
	verified_at: string | null;
	alternative_names: string[] | null;
	alternative_names_override: string[] | null;
};
type CreditArtistRow = ArtistRow & {
	youtube_checked_at: string | null;
	music_catalog_artist_channels: CreditChannelRow[];
};
type ChannelRow = {
	youtube_id: string;
	name: string;
	alternative_names: string[] | null;
	alternative_names_override: string[] | null;
	checked_at: string | null;
	music_catalog_artists: ArtistRow | null;
};
type TrackRow = {
	youtube_id: string;
	title: string;
	alternative_titles: string[] | null;
	alternative_titles_override: string[] | null;
	artist_credit: string;
	metadata_version: number | null;
	upload: boolean | null;
	recording_mbid: string | null;
	recording_checked_at: string | null;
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
	}>;
	music_catalog_highlights?: Array<{
		duration_ms: number;
		start_ms: number;
		end_ms: number;
		label: WrappedHighlight["label"];
	}>;
};

const creditChannels =
	"music_catalog_artist_channels(youtube_id,name,verified_at,alternative_names,alternative_names_override)";
const creditArtistColumns = `name,musicbrainz_id,alternative_names,youtube_checked_at,${creditChannels}`;
const trackColumns = `youtube_id,title,alternative_titles,alternative_titles_override,artist_credit,metadata_version,upload,recording_mbid,recording_checked_at,edited_at,title_metadata,classification_override,music_catalog_artists(youtube_id,${creditArtistColumns}),music_catalog_song_credits(position,credited_name,channel_id,role,music_catalog_artists(${creditArtistColumns}))`;
const highlightColumns =
	"music_catalog_highlights(duration_ms,start_ms,end_ms,label)";
const channelColumns =
	"youtube_id,name,checked_at,alternative_names,alternative_names_override";
const channelArtistColumns = "(name,musicbrainz_id,alternative_names)";
const channelIdPattern = /^UC[A-Za-z0-9_-]{22}$/;
const batchSize = 60;
const hitMs = 5 * 60_000;
const missMs = 30_000;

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
		[
			channel.name,
			...(channel.alternative_names_override ??
				withoutYouTubeTopicAliases(
					channel.alternative_names ?? [],
					channel.name,
				)),
		].some((name) => key(name) === wanted),
	);
	return matches.length === 1 ? matches[0].youtube_id : undefined;
}

export function catalogCreditAliases(
	name: string,
	artist: CreditArtistRow | null,
	channelId?: string,
) {
	if (!artist) return;
	const channel = artist.music_catalog_artist_channels.find(
		(channel) => channel.youtube_id === channelId && channel.verified_at,
	);
	const aliases = catalogAliases(
		channel?.alternative_names_override ?? [
			artist.name,
			channel?.name,
			...(artist.alternative_names ?? []),
			...withoutYouTubeTopicAliases(
				channel?.alternative_names ?? [],
				channel?.name,
			),
		],
		name,
	);
	return aliases.length || channel ? aliases : undefined;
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
		youtubeId: legacyChannel,
		alternativeNames: catalogCreditAliases(
			primary.name,
			primary,
			legacyChannel,
		),
		musicbrainzId: mbid(primary.musicbrainz_id),
	};
	const credits = [...row.music_catalog_song_credits]
		.sort((a, b) => a.position - b.position)
		.map(
			({ credited_name, channel_id, role, music_catalog_artists: artist }) => {
				const youtubeId = catalogCreditChannel(
					credited_name,
					channel_id,
					artist?.music_catalog_artist_channels,
				);
				return {
					name: credited_name,
					alternativeNames: catalogCreditAliases(
						credited_name,
						artist,
						youtubeId,
					),
					role: readSongArtistRole(role),
					youtubeId,
					channelFromArtist: !!youtubeId && youtubeId !== channel_id,
					musicbrainzId: mbid(artist?.musicbrainz_id),
				};
			},
		);
	const highlight = row.music_catalog_highlights?.[0];
	const titleMetadata = readSongTitleMetadata(row.title_metadata);
	return {
		videoId: row.youtube_id,
		title: row.title,
		alternativeTitles: catalogAliases(
			row.alternative_titles_override ?? row.alternative_titles ?? [],
			row.title,
		),
		aliasesPending: !(
			row.alternative_titles_override ?? row.alternative_titles
		),
		artistChannelsPending: row.music_catalog_song_credits.some(
			({ credited_name, channel_id, music_catalog_artists }) =>
				unresolvedCatalogArtistChannel(channel_id, music_catalog_artists) ||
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
		recordingCheckedAt: row.recording_checked_at ?? undefined,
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
const tracks = new LruCache<string, Cached<CatalogTrack>>(512);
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

function rememberTrack(videoId: string, track: CatalogTrack | null) {
	const prior = cachedCatalogTrack(videoId);
	if (
		prior?.editedAt &&
		track &&
		(!track.editedAt || prior.editedAt > track.editedAt)
	)
		return;
	remember(tracks, videoId, track);
	if (prior || track)
		for (const listener of trackListeners.get(videoId) ?? []) listener();
}

export function catalogNeedsEnrichment(track: CatalogTrack | null | undefined) {
	return (
		!track?.titleMetadata ||
		track.aliasesPending ||
		track.artistChannelsPending ||
		(!track.editedAt &&
			(track.metadataVersion !== CATALOG_METADATA_VERSION ||
				track.titleMetadata.recordingCreditVersion !==
					CATALOG_RECORDING_CREDIT_VERSION ||
				!track.recordingCheckedAt ||
				(!track.recording &&
					shouldCheckCatalogMatch(track.recordingCheckedAt))))
	);
}

export function catalogArtistNeedsEnrichment(
	artist: CatalogArtist | null | undefined,
) {
	return (
		artist?.aliasesPending ||
		((!artist?.musicbrainzId || !artist.checkedAt) &&
			shouldCheckCatalogMatch(artist?.checkedAt))
	);
}

export async function refreshCatalogTrack(videoId: string) {
	if (!isVideoId(videoId)) return;
	await queryTracks("youtube_id", [videoId], AbortSignal.timeout(3_000)).catch(
		() => undefined,
	);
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
	let query = supabase
		.from("music_catalog_songs")
		.select(analyzer ? `${trackColumns},${highlightColumns}` : trackColumns)
		.in(column, ids);
	if (analyzer) query = query.eq("music_catalog_highlights.analyzer", analyzer);
	const { data, error } = await query
		.abortSignal(signal)
		.overrideTypes<TrackRow[], { merge: false }>();
	if (error) throw error;
	const found = (data ?? [])
		.filter(({ youtube_id }) => isVideoId(youtube_id))
		.map(readTrack);
	const foundIds = new Set(found.map(({ videoId }) => videoId));
	for (const track of found)
		rememberTrack(track.videoId, { ...track, highlight: undefined });
	if (column === "youtube_id") {
		for (const id of ids) if (!foundIds.has(id)) rememberTrack(id, null);
	}
	return found;
}

export async function lookupCatalogTracks(
	{
		videoIds = [],
		recordingIds = [],
		analyzer,
	}: {
		videoIds?: string[];
		recordingIds?: string[];
		analyzer?: string;
	},
	signal?: AbortSignal,
): Promise<CatalogTrack[]> {
	const timeout = AbortSignal.timeout(analyzer ? 6_000 : 1_500);
	const budget = signal ? AbortSignal.any([signal, timeout]) : timeout;
	const found = new Map<string, CatalogTrack>();
	const uncached = videoIds.filter(isVideoId).filter((id) => {
		if (analyzer) return true;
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
	const { data, error } = await supabase
		.from("music_catalog_artist_channels")
		.select(
			column === "youtube_id"
				? `${channelColumns},music_catalog_artists${channelArtistColumns}`
				: `${channelColumns},music_catalog_artists!inner${channelArtistColumns}`,
		)
		.in(column, ids)
		.abortSignal(signal)
		.overrideTypes<ChannelRow[], { merge: false }>();
	if (error) throw error;
	const found = (data ?? [])
		.filter(({ youtube_id }) => isCatalogChannelId(youtube_id))
		.map((row) => {
			const identity = row.music_catalog_artists;
			const name = identity?.name ?? row.name;
			return {
				channelId: row.youtube_id,
				name,
				alternativeNames: catalogAliases(
					row.alternative_names_override ?? [
						...withoutYouTubeTopicAliases(
							row.alternative_names ?? [],
							row.name,
						),
						...(identity?.alternative_names ?? []),
						row.name,
					],
					name,
				),
				aliasesPending: !(
					row.alternative_names_override ?? row.alternative_names
				),
				musicbrainzId: mbid(identity?.musicbrainz_id),
				checkedAt: row.checked_at ?? undefined,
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
	}: { channelIds?: string[]; musicbrainzIds?: string[] },
	signal?: AbortSignal,
): Promise<CatalogArtist[]> {
	const timeout = AbortSignal.timeout(2_000);
	const budget = signal ? AbortSignal.any([signal, timeout]) : timeout;
	const found = new Map<string, CatalogArtist>();
	const uncached = channelIds.filter(isCatalogChannelId).filter((id) => {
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

const submitted = new LruCache<string, number>(256);
const playbackRetryMs = 4_000;
let contributionsPausedUntil = 0;
let discoveriesPausedUntil = 0;

export function catalogContributionResumeAt(followup = false) {
	return followup
		? contributionsPausedUntil
		: Math.max(contributionsPausedUntil, discoveriesPausedUntil);
}

export function isCatalogFollowup(target: CatalogBrowseTarget) {
	return "videoId" in target && !!cachedCatalogTrack(target.videoId);
}

type ContributionStatus =
	| "accepted"
	| "cached"
	| "unavailable"
	| "pending"
	| "recording_pending"
	| "artist_pending";
export type CatalogBrowseTarget = { videoId: string } | { channelId: string };
type Contribution =
	| {
			videoId: string;
			highlight?: WrappedHighlight & { analyzer: string };
			recordingHint?: string;
			playback?: true;
	  }
	| { channelId: string };

async function contribute(
	body: Contribution,
	signal?: AbortSignal,
	owner?: string,
): Promise<ContributionStatus | "paused" | undefined> {
	if (getYouTubeSyncAccount().status !== "ready" || signal?.aborted) return;
	const playback = "videoId" in body && (body.playback || !!body.recordingHint);
	if (
		Date.now() <
			catalogContributionResumeAt(playback || isCatalogFollowup(body)) &&
		!("highlight" in body && body.highlight)
	)
		return "paused";
	const {
		data: { session },
		error,
	} = await supabase.auth.getSession();
	if (error || !session) return;
	const token = syncSessionToken(owner ?? session.user.id, session);
	const key =
		"videoId" in body
			? `${session.user.id}:video:${body.videoId}:${body.recordingHint ? "recording" : (body.highlight?.analyzer ?? (playback ? "playback" : "metadata"))}`
			: `${session.user.id}:artist:${body.channelId}`;
	if ((submitted.get(key) ?? 0) > Date.now()) return "pending";
	submitted.set(key, Date.now() + missMs);
	const { data, error: contributionError } = await supabase.functions.invoke<{
		status: ContributionStatus;
	}>("music-catalog", {
		body,
		headers: { Authorization: `Bearer ${token}` },
		timeout: 18_000,
		signal,
	});
	if (signal?.aborted) {
		submitted.delete(key);
		return;
	}
	if (contributionError instanceof FunctionsHttpError) {
		const response = contributionError.context;
		if (response.status === 429 || response.status === 503) {
			const details = (await response.json().catch(() => undefined)) as
				| { status?: string; followup?: boolean }
				| undefined;
			if (response.status === 429) {
				const retryAfter = Number(response.headers.get("Retry-After"));
				const resumeAt =
					Date.now() +
					(Number.isFinite(retryAfter) && retryAfter > 0
						? Math.min(retryAfter, 3600) * 1_000
						: 60_000);
				if (details?.followup) contributionsPausedUntil = resumeAt;
				else discoveriesPausedUntil = resumeAt;
				return "paused";
			}
			if (details?.status === "youtube_key_unconfigured") {
				console.warn(
					"[music-catalog] Set YOUTUBE_DATA_API_KEY in Supabase to enable catalog contributions.",
				);
				contributionsPausedUntil = Date.now() + 60_000;
				return "paused";
			}
			if (playback) submitted.set(key, Date.now() + playbackRetryMs);
			return "pending";
		}
	}
	if (!contributionError && data) {
		if ("videoId" in body) {
			const cached = tracks.get(body.videoId);
			if (cached) cached.expires = 0;
			if (
				playback &&
				(data.status === "pending" || data.status === "recording_pending")
			)
				submitted.set(key, Date.now() + playbackRetryMs);
		} else {
			const cached = artists.get(body.channelId);
			if (cached) cached.expires = 0;
			if (artistListeners.has(body.channelId))
				void getCatalogArtist(body.channelId);
		}
		if (data.status === "unavailable") submitted.set(key, Date.now() + hitMs);
		return data.status;
	}
}

export function contributeCatalogBrowseTarget(
	target: CatalogBrowseTarget,
	owner: string,
	signal: AbortSignal,
) {
	return contribute(target, signal, owner);
}

export async function contributeCatalogVideo(
	videoId: string,
	highlight?: WrappedHighlight & { analyzer: string },
	signal?: AbortSignal,
	owner?: string,
): Promise<void> {
	if (isVideoId(videoId))
		await contribute({ videoId, highlight }, signal, owner).catch(
			() => undefined,
		);
}

export async function contributeCatalogRecording(
	videoId: string,
	recordingId: string,
) {
	const recordingHint = mbid(recordingId);
	if (!recordingHint) return;
	const track = cachedCatalogTrack(videoId);
	if (track?.recording || track?.editedAt) return;
	await contributeCatalogPlayback(videoId, recordingHint);
}

export async function contributeCatalogPlayback(
	videoId: string,
	recordingHint?: string,
) {
	const account = getYouTubeSyncAccount();
	if (!isVideoId(videoId) || account.status !== "ready") return;
	const publish = () =>
		contribute({ videoId, recordingHint, playback: true }).catch(
			() => undefined,
		);
	let status = await publish();
	for (const delay of [playbackRetryMs, 2 * playbackRetryMs]) {
		if (status !== "pending" && status !== "recording_pending") break;
		await new Promise((resolve) => setTimeout(resolve, delay));
		if (getYouTubeSyncAccount() !== account) return;
		status = await publish();
	}
	if (getYouTubeSyncAccount() === account && status && status !== "paused")
		await getCatalogTrack(videoId);
}

export async function contributeCatalogArtist(
	channelId: string,
): Promise<void> {
	if (isCatalogChannelId(channelId))
		await contribute({ channelId }).catch(() => undefined);
}
