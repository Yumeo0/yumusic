import { isTauri } from "@tauri-apps/api/core";
import { contributeCatalogVideo } from "../music/catalog";
import { mbid } from "../music/musicbrainz";
import type { Song } from "../music/song";
import { applySongEnrichment } from "../music/song-enrichment";
import { prepareTrackSource } from "../player/track-source";
import { parseDuration } from "../utils/utils";
import { isVideoId } from "../youtube/youtube.utils";
import { lookupWrappedCatalog, type WrappedCatalogMatch } from "./catalog";
import {
	analyzeWrappedAudio,
	canAnalyzeWrappedAudio,
	compatibleWrappedHighlight,
	type SavedWrappedCue,
	WRAPPED_ANALYZER,
	type WrappedHighlight,
} from "./highlights";
import type { WrappedProgress } from "./history";
import type { Track } from "./recap";
import type { WrappedSnapshot } from "./saved";
import { matchWrappedSongs, resolveWrappedCue } from "./soundtrack";
import { nextGenreCue, wrappedChapters, wrappedStorySoundtrack } from "./story";

type AnalyzedSong = {
	song: Song;
	highlight?: WrappedHighlight;
	contribution?: "metadata" | "highlight";
};

export async function analyzeWrappedSoundtrack(
	snapshot: Pick<WrappedSnapshot, "range" | "sections" | "recap" | "insights">,
	username: string,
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
	const catalog = await lookupWrappedCatalog([...tracks.values()], signal);
	const byVideo = new Map<string, WrappedCatalogMatch | undefined>();
	for (const { videoId } of tracks.values()) {
		if (isVideoId(videoId)) byVideo.set(videoId, undefined);
	}
	for (const entry of catalog) byVideo.set(entry.song.id, entry);

	const known = new Map<string, Song | null>();
	const analyzed = new Map<string, AnalyzedSong | undefined>();
	const failedHighlights = new Set<string>();
	for (const track of tracks.values()) {
		if (isVideoId(track.videoId)) continue;
		const recording = mbid(track.recording);
		if (!recording) continue;
		const candidates = catalog.filter((row) => row.recording === recording);
		if (
			candidates.length === 1 &&
			matchWrappedSongs(track, [candidates[0].song]).length
		)
			known.set(track.id, {
				...candidates[0].song,
				thumbnail: track.cover ?? "",
			});
	}

	const findCatalogEntry = async (videoId: string) => {
		if (!byVideo.has(videoId)) {
			const [match] = await lookupWrappedCatalog([{ videoId }], signal);
			byVideo.set(videoId, match?.song.id === videoId ? match : undefined);
		}
		return byVideo.get(videoId);
	};

	let analyzerSupport: Promise<boolean> | undefined;
	let cueProgress = "";
	const analyze = async (song: Song): Promise<AnalyzedSong | undefined> => {
		if (failedHighlights.has(song.id)) return;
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
		const entry = await findCatalogEntry(song.id);
		const highlight = compatibleWrappedHighlight(
			entry?.highlight,
			parseDuration(song.duration) ||
				(entry?.song.titleMetadata?.durationMs ?? 0) / 1000,
		);
		if (highlight)
			return {
				song: entry?.enrichment
					? applySongEnrichment(song, entry.enrichment)
					: song,
				highlight,
			};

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
			const actualEntry = source.videoId
				? await findCatalogEntry(mediaId)
				: undefined;
			const previous = source.videoId ? analyzed.get(mediaId) : undefined;
			const cached =
				compatibleWrappedHighlight(actualEntry?.highlight, source.duration) ??
				compatibleWrappedHighlight(previous?.highlight, source.duration);
			const mediaSong =
				track.song.id === mediaId
					? track.song
					: {
							...track.song,
							id: mediaId,
							alternativeTitles: undefined,
							titleMetadata: undefined,
							classificationOverride: undefined,
							catalogMetadataVersion: undefined,
							catalogEditedAt: undefined,
						};
			found = {
				song: actualEntry?.enrichment
					? applySongEnrichment(mediaSong, actualEntry.enrichment)
					: mediaSong,
				highlight: cached,
			};
			if (source.videoId && !cached && !previous) {
				analyzerSupport ??= canAnalyzeWrappedAudio();
				if (await analyzerSupport) {
					progress(
						`Finding a highlight in ${found.song.title} ${cueProgress}…`,
					);
					const budget = AbortSignal.any([
						signal,
						AbortSignal.timeout(240_000),
					]);
					try {
						found.highlight = await analyzeWrappedAudio(source, budget);
					} catch (error) {
						signal.throwIfAborted();
						console.warn("[wrapped] Could not analyze soundtrack audio", error);
						failedHighlights.add(song.id);
						return;
					}
					if (found.highlight) found.contribution = "highlight";
				}
			}
			if (source.videoId) {
				if (!cached && !actualEntry?.enrichment)
					found.contribution ??= "metadata";
				analyzed.set(mediaId, found);
			}
		} catch {
			signal.throwIfAborted();
		}
		analyzed.set(song.id, found);
		return found;
	};

	const clips: SavedWrappedCue[] = [];
	const contributions = new Map<string, Promise<void>>();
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
		const { song, contribution, trackId, highlight } = resolved;
		clips.push({
			key: cue.key,
			trackId,
			song: {
				id: song.id,
				title: song.title,
				artist: song.artist,
				thumbnail: song.thumbnail,
				...(song.alternativeTitles?.length
					? { alternativeTitles: song.alternativeTitles }
					: {}),
				...(song.artists?.some(
					({ alternativeNames }) => alternativeNames?.length,
				)
					? { artists: song.artists }
					: {}),
				...(song.titleMetadata ? { titleMetadata: song.titleMetadata } : {}),
				...(song.classificationOverride && {
					classificationOverride: song.classificationOverride,
				}),
				...(song.catalogEditedAt
					? { catalogEditedAt: song.catalogEditedAt }
					: {}),
			},
			highlight,
		});
		if (owner && contribution && !contributions.has(song.id)) {
			const timing =
				contribution === "highlight" && highlight
					? { ...highlight, analyzer: WRAPPED_ANALYZER }
					: undefined;
			contributions.set(
				song.id,
				contributeCatalogVideo(song.id, timing, signal, owner).catch(
					() => undefined,
				),
			);
		}
	}
	await Promise.all(contributions.values());
	signal.throwIfAborted();
	return clips;
}
