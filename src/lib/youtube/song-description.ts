import { LruCache } from "@/lib/utils/lru-cache";
import { getYoutubeClient } from "./client-session";

// Raw YouTube descriptions for source inspection, cached per video.
const resolved = new LruCache<string, string>(256);
const inFlight = new Map<string, Promise<string | null>>();

/** Fetches one description from the player response's short description. */
async function fetchDescription(videoId: string): Promise<string | null> {
	try {
		const client = await getYoutubeClient();
		const { basic_info: info } = await client.getBasicInfo(videoId);
		return info.short_description?.trim() || null;
	} catch (error) {
		console.warn("[descriptions] could not fetch description:", videoId, error);
		return null;
	}
}

/**
 * A video's description, from the session cache when known. Concurrent
 * requests for the same video share one fetch; failures are not cached, so a
 * later visit retries them.
 */
export function fetchSongDescription(videoId: string): Promise<string | null> {
	const known = resolved.get(videoId);
	if (known !== undefined) return Promise.resolve(known);
	const pending = inFlight.get(videoId);
	if (pending) return pending;
	const promise = fetchDescription(videoId)
		.then((description) => {
			if (description) resolved.set(videoId, description);
			return description;
		})
		.finally(() => inFlight.delete(videoId));
	inFlight.set(videoId, promise);
	return promise;
}

/** Records a description seen during playback or a download, skipping refetches. */
export function rememberSongDescription(videoId: string, description: string) {
	if (description) resolved.set(videoId, description);
}
