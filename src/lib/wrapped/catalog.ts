import { lookupCatalogArtists, lookupCatalogTracks } from "../music/catalog";
import { mbid } from "../music/musicbrainz";
import type { Song } from "../music/song";
import {
	catalogSongEnrichment,
	type SongEnrichment,
} from "../music/song-enrichment";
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
	enrichment?: SongEnrichment;
	highlight?: WrappedHighlight;
};

export async function lookupWrappedArtistChannels(
	ids: string[],
	signal: AbortSignal,
) {
	const budget = AbortSignal.any([signal, AbortSignal.timeout(2_000)]);
	const artists = await lookupCatalogArtists(
		{ musicbrainzIds: ids },
		budget,
	).catch(() => []);
	signal.throwIfAborted();
	return artists.flatMap(({ musicbrainzId, channelId }) =>
		musicbrainzId && channelId ? [{ musicbrainzId, youtubeId: channelId }] : [],
	);
}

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
	return rows.map((row) => ({
		song: {
			id: row.videoId,
			title: row.title,
			alternativeTitles: row.alternativeTitles,
			artist: row.artistCredit,
			artistId: row.credits[0]?.youtubeId ?? row.artist?.youtubeId,
			artists: row.credits.length
				? row.credits.map(({ name, youtubeId, role, alternativeNames }) => ({
						name,
						id: youtubeId,
						...(role && { role }),
						...(alternativeNames && { alternativeNames }),
					}))
				: undefined,
			thumbnail: "",
			upload: row.upload,
			titleMetadata: row.titleMetadata,
			classificationOverride: row.classificationOverride,
			catalogEditedAt: row.editedAt,
			duration: row.titleMetadata?.durationMs
				? formatDuration(row.titleMetadata.durationMs / 1000)
				: undefined,
		},
		recording: row.recording,
		enrichment: catalogSongEnrichment(row),
		highlight: isWrappedHighlight(row.highlight) ? row.highlight : undefined,
	}));
}
