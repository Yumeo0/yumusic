import type { YT } from "youtubei.js/web";
import { getDownloadEntry, hydrateDownloads } from "@/lib/downloads/downloads";
import {
	cachedCatalogTrack,
	catalogNeedsEnrichment,
} from "@/lib/music/catalog";
import { prioritizeCatalogVideo } from "@/lib/music/catalog-browse";
import type { Song } from "@/lib/music/song";
import { rememberSongVersion } from "@/lib/stores/song-versions";
import { biggestThumb, hiResThumb, parseDuration } from "@/lib/utils/utils";
import { rememberCatalogYouTubeVideo } from "@/lib/youtube/catalog-source";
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
		() => deck.preloadStream(),
	);
	if (intent === "play" && track.catalogContributionId)
		prioritizeCatalogVideo(track.catalogContributionId);
	return track;
}

export async function prepareTrackSource<T>(
	song: Song,
	{ intent, signal, background, preferKnownVideo }: TrackSourceOptions,
	prepare: (source: DeckSource) => Promise<T>,
	preloadStream?: () => (() => void) | undefined,
): Promise<{ track: LoadedTrack; prepared: T }> {
	// A known local file can be attached in the initiating click, before
	// React renders the new queue. Still await the index on a cold miss.
	if (!getDownloadEntry(song.id)) await hydrateDownloads();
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
			signal.throwIfAborted();
			return {
				prepared,
				track: {
					videoId: source.videoId,
					song: entry.description
						? { ...song, description: entry.description }
						: song,
					artwork: entry.thumbnail ?? undefined,
					catalogContributionId:
						intent !== "prepare" &&
						source.videoId === song.id &&
						catalogNeedsEnrichment(cachedCatalogTrack(song.id))
							? song.id
							: undefined,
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
	signal.throwIfAborted();
	const cancel = isVideoId(song.id) ? preloadStream?.() : undefined;
	if (cancel) signal.addEventListener("abort", cancel, { once: true });
	try {
		return await prepareStreamTrack(
			song,
			{ intent, signal, background },
			prepare,
		);
	} catch (error) {
		signal.throwIfAborted();
		const fallback = deferred ? await fromDownload() : undefined;
		if (fallback) return fallback;
		throw error;
	} finally {
		if (cancel) signal.removeEventListener("abort", cancel);
		cancel?.();
	}
}

async function prepareStreamTrack<T>(
	song: Song,
	{ intent, signal, background }: TrackSourceOptions,
	prepare: (source: DeckSource) => Promise<T>,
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
	const source: DeckSource = {
		kind: "stream",
		duration: info.duration ?? 0,
		videoId,
		open: (signal) =>
			createSabrAudioSource(videoId, videoInfo, innertube, signal, {
				background,
				playerClient: stream.playerClient,
			}),
	};
	const prepared = await prepare(source);
	signal.throwIfAborted();
	if (videoId === song.id) rememberCatalogYouTubeVideo(videoInfo);
	const description = info.short_description?.trim();
	if (description && videoId === song.id)
		rememberSongDescription(videoId, description);
	if (description && videoId === song.id) song = { ...song, description };
	if (stream.songVersion) rememberSongVersion(requested, song);
	const catalogContributionId =
		intent !== "prepare" &&
		videoId === song.id &&
		info.is_unlisted !== true &&
		!info.is_private &&
		catalogNeedsEnrichment(cachedCatalogTrack(videoId))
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
			artwork,
			catalogContributionId,
		},
		prepared,
	};
}
