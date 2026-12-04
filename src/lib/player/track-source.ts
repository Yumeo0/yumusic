import type { YT } from "youtubei.js/web";
import { getDownloadEntry, hydrateDownloads } from "@/lib/downloads/downloads";
import {
	CATALOG_METADATA_VERSION,
	contributeCatalogVideo,
	getCatalogTrack,
	shouldCheckCatalogMatch,
} from "@/lib/music/catalog";
import type { Song } from "@/lib/music/song";
import {
	applySongEnrichment,
	catalogSongEnrichment,
	type SongEnrichment,
} from "@/lib/music/song-enrichment";
import { rememberSongVersion } from "@/lib/stores/song-versions";
import { biggestThumb, hiResThumb, parseDuration } from "@/lib/utils/utils";
import {
	getPlaybackStream,
	getSongStream,
} from "@/lib/youtube/playback-stream";
import { rememberSongDescription } from "@/lib/youtube/song-description";
import { applySongVersion } from "@/lib/youtube/song-version";
import { isVideoId } from "@/lib/youtube/youtube.utils";
import type { DeckSource, PlaybackDeck } from "./playback-deck";

export interface LoadedTrack {
	song: Song;
	videoId?: string;
	videoInfo?: YT.VideoInfo;
	enrichment?: SongEnrichment;
	artwork?: string;
	catalogContributionId?: string;
}

type TrackSourceOptions = {
	intent: "play" | "prepare" | "preload";
	background?: boolean;
	preferKnownVideo?: boolean;
	signal: AbortSignal;
};

export async function loadTrack(
	deck: PlaybackDeck,
	song: Song,
	options: Omit<TrackSourceOptions, "background"> & {
		preview?: {
			seconds?: number;
			background: boolean;
			startAt?: (videoId: string | undefined, duration: number) => number;
		};
		volume: () => number;
		onPlaybackError: (error: unknown) => void;
	},
): Promise<LoadedTrack> {
	const { signal, intent, preview, volume, onPlaybackError } = options;
	const mount = {
		volume,
		onPlaybackError,
		autoPlay: intent === "play",
		preview: !!preview,
		previewEnd: preview?.seconds,
	};
	const { track } = await prepareTrackSource(
		song,
		{
			intent,
			signal,
			background: preview?.background,
			preferKnownVideo: options.preferKnownVideo,
		},
		(source) =>
			deck.mount(source, {
				...mount,
				previewStart: preview?.startAt?.(source.videoId, source.duration),
			}),
	);
	if (intent === "play" && track.catalogContributionId)
		void contributeCatalogVideo(track.catalogContributionId).catch(
			() => undefined,
		);
	return track;
}

export async function prepareTrackSource<T>(
	song: Song,
	{ intent, signal, background, preferKnownVideo }: TrackSourceOptions,
	prepare: (source: DeckSource) => Promise<T>,
): Promise<{ track: LoadedTrack; prepared: T }> {
	const catalog = getCatalogTrack(song.id).catch(() => null);
	await hydrateDownloads();
	signal.throwIfAborted();
	const entry = getDownloadEntry(song.id);
	const fromDownload = async () => {
		if (!entry) return;
		const source: DeckSource = {
			kind: "file",
			path: entry.path,
			duration: parseDuration(entry.duration ?? song.duration),
			videoId: isVideoId(entry.videoId) ? entry.videoId : undefined,
		};
		try {
			const prepared = await prepare(source);
			const metadata = catalogSongEnrichment(await catalog);
			const enrichment = entry.description
				? { ...metadata, description: entry.description }
				: metadata;
			signal.throwIfAborted();
			return {
				prepared,
				track: {
					videoId: source.videoId,
					song: applySongEnrichment(song, enrichment),
					enrichment,
					artwork: entry.thumbnail ?? undefined,
				},
			};
		} catch (error) {
			signal.throwIfAborted();
			// Keep the file indexed so kept downloads do not re-download an entire playlist.
			console.warn(
				"[player] Could not play downloaded audio:",
				entry.path,
				error,
			);
		}
	};
	// Older downloads may contain YouTube's paired album track under the
	// original video's ID. Prefer verified media when seeking to a saved cue.
	const deferred = preferKnownVideo && entry && !isVideoId(entry.videoId);
	const local = deferred ? undefined : await fromDownload();
	if (local) return local;
	try {
		return await prepareStreamTrack(
			song,
			{ intent, signal, background },
			prepare,
			catalog,
		);
	} catch (error) {
		signal.throwIfAborted();
		const fallback = deferred ? await fromDownload() : undefined;
		if (fallback) return fallback;
		throw error;
	}
}

async function prepareStreamTrack<T>(
	song: Song,
	{ intent, signal, background }: TrackSourceOptions,
	prepare: (source: DeckSource) => Promise<T>,
	requestedCatalog: ReturnType<typeof getCatalogTrack>,
): Promise<{ track: LoadedTrack; prepared: T }> {
	if (!isVideoId(song.id))
		throw new Error(`Invalid video id "${song.id}" for "${song.title}"`);
	const [stream, { createSabrAudioSource }] = await Promise.all([
		intent === "prepare"
			? getSongStream(song.id, signal, background)
			: getPlaybackStream(song.id, signal),
		import("@/lib/youtube/sabr-source"),
	]);
	signal.throwIfAborted();
	const requested = song;
	if (stream.songVersion) {
		song = applySongVersion(song, stream.songVersion);
	}
	const { videoInfo, innertube } = stream;
	const info = videoInfo.basic_info;
	const videoId = info.id;
	if (
		!videoId ||
		!videoInfo.streaming_data ||
		info.is_live ||
		info.is_post_live_dvr
	)
		throw new Error("This track is unavailable on this device.");
	const catalog =
		videoId !== song.id
			? null
			: videoId === requested.id
				? requestedCatalog
				: getCatalogTrack(videoId).catch(() => null);
	const source: DeckSource = {
		kind: "stream",
		duration: info.duration ?? 0,
		videoId,
		open: (signal) =>
			createSabrAudioSource(videoId, videoInfo, innertube, signal, {
				background,
			}),
	};
	const prepared = await prepare(source);
	const cached = await catalog;
	signal.throwIfAborted();
	const description = info.short_description?.trim();
	if (description && videoId === song.id)
		rememberSongDescription(videoId, description);
	const metadata = catalogSongEnrichment(cached);
	const enrichment = description ? { ...metadata, description } : metadata;
	song = applySongEnrichment(song, enrichment);
	if (stream.songVersion) rememberSongVersion(requested, song);
	const catalogContributionId =
		intent !== "prepare" &&
		videoId === song.id &&
		info.is_unlisted === false &&
		!info.is_private &&
		(cached?.metadataVersion !== CATALOG_METADATA_VERSION ||
			!cached.recordingCheckedAt ||
			(!cached.recording && shouldCheckCatalogMatch(cached.recordingCheckedAt)))
			? videoId
			: undefined;
	const best = biggestThumb(info.thumbnail);
	// Keep the square artwork from music listings when YouTube returns a video thumbnail.
	const artwork =
		best &&
		(/googleusercontent\.com|ggpht\.com/.test(song.thumbnail)
			? hiResThumb(song.thumbnail, 1024)
			: info.category === "Music"
				? hiResThumb(best.url)
				: best.url);
	return {
		track: {
			videoId,
			videoInfo,
			song,
			enrichment,
			artwork,
			catalogContributionId,
		},
		prepared,
	};
}
