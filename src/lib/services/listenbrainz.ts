import packageJson from "../../../package.json";
import { catalogNeedsEnrichment, getCatalogTrack } from "../music/catalog";
import { prioritizeCatalogVideo } from "../music/catalog-browse";
import { applyCatalogSong } from "../music/catalog-song";
import type { Song } from "../music/song";
import {
	catalogSongDisplayTitle,
	songDisplayArtist,
} from "../music/song-title-metadata";
import { isVideoId } from "../youtube/youtube.utils";
import {
	LISTENBRAINZ_API,
	ListenBrainzError,
	listenBrainzRequest,
} from "./listenbrainz-api";

export interface RecordingMbids {
	recording: string;
	artists?: string[];
	release?: string;
}

export interface ListenPayload {
	token: string;
	trackName: string;
	artistName: string;
	album?: string;
	videoId?: string;
	durationSeconds?: number;
	mbids?: RecordingMbids | null;
	artistMbids?: string[];
	/** Unix seconds — omitted for "playing now" listens. */
	listenedAt?: number;
}

/** Resolve IDs for the exact media URL. Pending catalog work never blocks a listen. */
export async function resolveListenMetadata(song: Song, videoId = song.id) {
	const track = await getCatalogTrack(videoId).catch(() => null);
	if (isVideoId(videoId) && catalogNeedsEnrichment(track))
		prioritizeCatalogVideo(videoId);
	const resolved = applyCatalogSong({ ...song, id: videoId }, track);
	const artistMbids = [
		...new Set(
			track?.credits.flatMap(({ musicbrainzId }) => musicbrainzId ?? []),
		),
	];
	return {
		trackName: catalogSongDisplayTitle(resolved, "original", true),
		artistName: songDisplayArtist(resolved, "original"),
		artistMbids,
		mbids: track?.recording ? { recording: track.recording } : null,
	};
}

/** Submits a single (finished) or "playing now" listen. */
export async function submitListen(payload: ListenPayload): Promise<void> {
	const artistMbids = payload.mbids?.artists?.length
		? payload.mbids.artists
		: payload.artistMbids;
	const listen: Record<string, unknown> = {
		track_metadata: {
			artist_name: payload.artistName,
			track_name: payload.trackName,
			...(payload.album ? { release_name: payload.album } : {}),
			additional_info: {
				...(payload.durationSeconds &&
				Number.isFinite(payload.durationSeconds) &&
				payload.durationSeconds > 0
					? { duration_ms: Math.round(payload.durationSeconds * 1000) }
					: {}),
				...(payload.mbids ? { recording_mbid: payload.mbids.recording } : {}),
				...(artistMbids?.length ? { artist_mbids: artistMbids } : {}),
				...(payload.mbids?.release
					? { release_mbid: payload.mbids.release }
					: {}),
				submission_client: "YuMusic",
				submission_client_version: packageJson.version,
				music_service: "youtube.com",
				...(isVideoId(payload.videoId)
					? {
							origin_url: `https://music.youtube.com/watch?v=${payload.videoId}`,
						}
					: {}),
			},
		},
		...(payload.listenedAt ? { listened_at: payload.listenedAt } : {}),
	};
	const res = await fetch(`${LISTENBRAINZ_API}/submit-listens`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Token ${payload.token}`,
		},
		body: JSON.stringify({
			listen_type: payload.listenedAt ? "single" : "playing_now",
			payload: [listen],
		}),
	});
	if (!res.ok) throw new Error(`ListenBrainz submit failed: ${res.status}`);
}

export async function validateListenbrainzToken(
	token: string,
	signal = new AbortController().signal,
): Promise<{ valid: boolean; user?: string }> {
	try {
		const res = await listenBrainzRequest("/validate-token", token, signal);
		const data = (await res.json()) as { valid?: boolean; user_name?: string };
		const user =
			typeof data.user_name === "string" ? data.user_name : undefined;
		return { valid: data.valid === true && Boolean(user), user };
	} catch (error) {
		if (
			error instanceof ListenBrainzError &&
			[400, 401, 403].includes(error.status)
		) {
			return { valid: false };
		}
		throw error;
	}
}
