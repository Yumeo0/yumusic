import {
	type CatalogTrack,
	catalogNeedsEnrichment,
	lookupCatalogTracks,
} from "../music/catalog";
import { queueCatalogBrowseTargets } from "../music/catalog-browse";
import { applyCatalogSong } from "../music/catalog-song";
import { mbid } from "../music/musicbrainz";
import type { Song } from "../music/song";
import { formatDuration } from "../utils/utils";
import { isVideoId } from "../youtube/youtube.utils";
import {
	isWrappedHighlight,
	WRAPPED_ANALYZER,
	type WrappedHighlight,
} from "./highlights";
import type { Track } from "./recap";

export type WrappedCatalogMatch = {
	song: Song;
	recording?: string;
	track?: CatalogTrack;
	highlight?: WrappedHighlight;
};

export async function lookupWrappedCatalog(
	tracks: Pick<Track, "videoId" | "recording">[],
	signal: AbortSignal,
): Promise<WrappedCatalogMatch[]> {
	const videoIds: string[] = [];
	const recordingIds: string[] = [];
	for (const { videoId, recording } of tracks) {
		if (isVideoId(videoId)) videoIds.push(videoId);
		else {
			const id = mbid(recording);
			if (id) recordingIds.push(id);
		}
	}
	const budget = AbortSignal.any([signal, AbortSignal.timeout(6_000)]);
	const rows = await lookupCatalogTracks(
		{ videoIds, recordingIds, analyzer: WRAPPED_ANALYZER },
		budget,
	).catch(() => []);
	signal.throwIfAborted();
	const byVideo = new Map(rows.map((row) => [row.videoId, row]));
	queueCatalogBrowseTargets(
		videoIds
			.filter((id) => catalogNeedsEnrichment(byVideo.get(id)))
			.map((videoId) => ({ videoId })),
	);
	return rows.map((row) => ({
		song: applyCatalogSong(
			{
				id: row.videoId,
				title: row.title,
				artist: row.artistCredit,
				thumbnail: "",
				duration: row.titleMetadata?.durationMs
					? formatDuration(row.titleMetadata.durationMs / 1000)
					: undefined,
			},
			row,
		),
		recording: row.recording,
		track: row,
		highlight: isWrappedHighlight(row.highlight) ? row.highlight : undefined,
	}));
}
