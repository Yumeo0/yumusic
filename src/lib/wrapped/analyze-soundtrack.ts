import { isTauri } from "@tauri-apps/api/core";
import type { Song } from "../music/song";
import { prepareTrackSource } from "../player/track-source";
import { getSongStream } from "../youtube/playback-stream";
import { getTrackQueueMeta } from "../youtube/track-meta";
import { isVideoId } from "../youtube/youtube.utils";
import { cacheWrappedCatalogSong, lookupWrappedCatalog } from "./catalog";
import {
	analyzeWrappedAudio,
	canAnalyzeWrappedAudio,
	type SavedWrappedCue,
	type WrappedHighlight,
} from "./highlights";
import type { WrappedListen, WrappedProgress } from "./history";
import { type Track, wrappedTrackIds } from "./recap";
import type { WrappedSnapshot } from "./saved";
import { matchWrappedSongs, resolveWrappedCue } from "./soundtrack";
import { nextGenreCue, wrappedChapters, wrappedStorySoundtrack } from "./story";

type AnalyzedSong = {
	song: Song;
	publicSong?: Song;
	highlight?: WrappedHighlight;
};

export async function analyzeWrappedSoundtrack(
	snapshot: Pick<WrappedSnapshot, "range" | "sections" | "recap" | "insights">,
	username: string,
	listens: WrappedListen[],
	owner: string | null,
	progress: WrappedProgress,
	signal: AbortSignal,
): Promise<SavedWrappedCue[]> {
	if (!isTauri() || !snapshot.recap.total) return [];
	const chapters = wrappedChapters(
		username,
		snapshot.recap,
		snapshot.insights,
		snapshot.sections,
		snapshot.range,
	);
	const soundtrack = wrappedStorySoundtrack(chapters, snapshot.recap);
	const cues = [...new Set(soundtrack.cues.filter((cue) => cue !== undefined))];
	const bonusCues = new Set(
		Object.values(soundtrack.reveals).flatMap((reveal) =>
			reveal.slice(0, -1).map(({ cue }) => cue),
		),
	);
	// Each genre stop offers an optional preview alongside the chapter soundtrack.
	for (const stop of chapters.flatMap(
		(chapter) => chapter.genreRoute?.stops ?? [],
	))
		if (stop.tracks.length)
			cues.push(nextGenreCue(stop, 0, undefined, undefined));
	if (!cues.length) return [];

	progress("Finding songs for your Wrapped…");
	const tracks = new Map<string, Track>();
	for (const cue of cues)
		for (const track of cue.tracks) tracks.set(track.id, track);
	const creditByTrack = new Map<string, WrappedListen["artists"]>();
	const trackIdOf = wrappedTrackIds(listens);
	for (const listen of listens) {
		const id = trackIdOf(listen)?.id;
		if (!id || !tracks.has(id)) continue;
		const current = creditByTrack.get(id);
		if (!current?.some(({ mbid }) => mbid))
			creditByTrack.set(id, listen.artists);
	}

	const [catalog, canAnalyze] = await Promise.all([
		lookupWrappedCatalog([...tracks.values()], signal),
		canAnalyzeWrappedAudio(),
	]);
	const checkedCatalog = new Set(
		[...tracks.values()].flatMap(({ videoId }) =>
			isVideoId(videoId) ? [videoId] : [],
		),
	);
	const known = new Map<string, Song | null>();
	const analyzed = new Map<string, AnalyzedSong | undefined>();
	const failedHighlights = new Set<string>();
	for (const entry of catalog) {
		checkedCatalog.add(entry.song.id);
		if (entry.highlight)
			analyzed.set(entry.song.id, { ...entry, publicSong: entry.song });
	}
	for (const track of tracks.values()) {
		if (isVideoId(track.videoId)) continue;
		const candidates = catalog.filter(
			(row) => row.recording === track.recording && !!track.recording,
		);
		if (
			candidates.length === 1 &&
			matchWrappedSongs(track, [candidates[0].song]).length
		)
			known.set(track.id, {
				...candidates[0].song,
				thumbnail: track.cover ?? "",
			});
	}

	const findHighlight = async (videoId: string) => {
		if (!checkedCatalog.has(videoId)) {
			checkedCatalog.add(videoId);
			const [match] = await lookupWrappedCatalog([{ videoId }], signal);
			if (match?.highlight)
				analyzed.set(videoId, { ...match, publicSong: match.song });
		}
		return analyzed.get(videoId)?.highlight;
	};

	let cueProgress = "";
	const analyze = async (song: Song): Promise<AnalyzedSong | undefined> => {
		if (failedHighlights.has(song.id)) return;
		await findHighlight(song.id);
		const existing = analyzed.get(song.id);
		if (analyzed.has(song.id))
			return (
				existing && {
					...existing,
					song: {
						...existing.song,
						thumbnail: song.thumbnail || existing.song.thumbnail,
					},
				}
			);
		const lookupBudget = AbortSignal.any([signal, AbortSignal.timeout(18_000)]);
		let found: AnalyzedSong | undefined;
		try {
			const { track, prepared: source } = await prepareTrackSource(
				song,
				{
					intent: "prepare",
					background: true,
					signal: lookupBudget,
					preferKnownVideo: true,
				},
				async (source) => source,
			);
			// Use the video that supplied the bytes even if YouTube redirected the lookup.
			const mediaId = source.videoId ?? track.song.id;
			if (!isVideoId(mediaId)) return;
			const cached = await findHighlight(mediaId);
			found = {
				song: { ...track.song, id: mediaId },
				publicSong: analyzed.get(mediaId)?.publicSong,
				highlight: source.videoId ? cached : undefined,
			};
			if (source.videoId && !analyzed.has(mediaId) && canAnalyze) {
				progress(`Finding a highlight in ${found.song.title} ${cueProgress}…`);
				const budget = AbortSignal.any([signal, AbortSignal.timeout(240_000)]);
				try {
					found.highlight = await analyzeWrappedAudio(source, budget);
				} catch (error) {
					signal.throwIfAborted();
					console.warn("[wrapped] Could not analyze soundtrack audio", error);
					failedHighlights.add(song.id);
					return;
				}
			}
			if (owner && source.videoId && !found.publicSong) {
				const info =
					track.videoInfo?.basic_info ??
					(await getSongStream(
						mediaId,
						AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
						true,
					)
						.then(({ videoInfo }) => videoInfo.basic_info)
						.catch(() => undefined));
				if (
					info?.id === mediaId &&
					info.is_unlisted === false &&
					!info.is_private &&
					info.title
				) {
					const metadata =
						track.song.artists?.length && song.id === mediaId
							? null
							: await getTrackQueueMeta(mediaId);
					const artists = metadata?.artists ?? track.song.artists;
					found.publicSong = {
						...found.song,
						title: info.title,
						artist:
							artists?.map(({ name }) => name).join(", ") ||
							info.author?.replace(/\s+-\s+Topic$/i, "").trim() ||
							"",
						artistId: artists?.[0]?.id,
						artists,
					};
				}
			}
			analyzed.set(mediaId, found);
		} catch {
			signal.throwIfAborted();
		}
		analyzed.set(song.id, found);
		return found;
	};

	const clips: SavedWrappedCue[] = [];
	const published = new Set<string>();
	for (const [index, cue] of cues.entries()) {
		signal.throwIfAborted();
		cueProgress = `(${index + 1} of ${cues.length})`;
		progress(`Finding soundtrack cue ${cueProgress}…`);
		let failedSong: string | undefined;
		const resolved = await resolveWrappedCue(
			cue,
			known,
			signal,
			async (song) => {
				const result = await analyze(song);
				if (failedHighlights.has(song.id)) failedSong ??= song.title;
				return result;
			},
		);
		if (!resolved?.highlight && failedSong && !bonusCues.has(cue))
			throw new Error(`Could not finish analyzing ${failedSong}. Try again.`);
		if (!resolved) continue;
		const { song, publicSong, trackId, highlight } = resolved;
		clips.push({
			key: cue.key,
			trackId,
			song: {
				id: song.id,
				title: song.title,
				artist: song.artist,
				thumbnail: song.thumbnail,
			},
			highlight,
		});
		if (owner && publicSong && !published.has(song.id)) {
			published.add(song.id);
			await cacheWrappedCatalogSong(
				owner,
				publicSong,
				trackId ? tracks.get(trackId)?.recording : undefined,
				trackId ? creditByTrack.get(trackId) : undefined,
				highlight,
				signal,
			).catch(() => undefined);
		}
	}
	signal.throwIfAborted();
	return clips;
}
