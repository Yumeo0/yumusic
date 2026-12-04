import { supabase } from "../sync/client";
import { LruCache } from "../utils/lru-cache";
import { isVideoId } from "../youtube/youtube.utils";
import { mbid } from "./musicbrainz";

type CatalogTrack = {
	recording?: string;
	artist?: { name: string; youtubeId?: string; musicbrainzId?: string };
};

const tracks = new LruCache<
	string,
	{ track: CatalogTrack | null; expires: number }
>(256);
const pending = new Map<string, Promise<CatalogTrack | null>>();
const CACHE_MS = 5 * 60_000;

/** Reuse the identifiers for this video. A recording may have several distinct videos. */
export async function getCatalogTrack(
	videoId: string,
): Promise<CatalogTrack | null> {
	if (!isVideoId(videoId)) return null;
	const cached = tracks.get(videoId);
	if (cached && cached.expires > Date.now()) return cached.track;
	const inFlight = pending.get(videoId);
	if (inFlight) return inFlight;

	const request = Promise.resolve(
		supabase
			.from("music_catalog_songs")
			.select(
				"recording_mbid, music_catalog_artists(name, youtube_id, musicbrainz_id)",
			)
			.eq("youtube_id", videoId)
			.abortSignal(AbortSignal.timeout(1_500))
			.maybeSingle(),
	)
		.then(({ data, error }) => {
			if (error) return null;
			const artist = data?.music_catalog_artists;
			const track = data && {
				recording: mbid(data.recording_mbid),
				artist: artist
					? {
							name: artist.name,
							youtubeId: /^UC[A-Za-z0-9_-]{22}$/.test(artist.youtube_id ?? "")
								? (artist.youtube_id ?? undefined)
								: undefined,
							musicbrainzId: mbid(artist.musicbrainz_id),
						}
					: undefined,
			};
			tracks.set(videoId, { track, expires: Date.now() + CACHE_MS });
			return track;
		})
		.catch(() => null)
		.finally(() => pending.delete(videoId));
	pending.set(videoId, request);
	return request;
}
