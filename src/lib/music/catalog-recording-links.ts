import { LruCache } from "../utils/lru-cache";
import { proxiedFetch, USER_AGENT } from "../utils/tauri";
import { trackCatalogActivity } from "./catalog-activity";
import {
	type MusicBrainzGet,
	type MusicBrainzUrlLookup,
	mbid,
	musicBrainzResourceLimit,
	recordingSearchQuery,
	urlRelationshipIds,
	youtubeRecordingLookupParams,
} from "./musicbrainz";
import {
	type MusicBrainzRecording,
	matchingRecordings,
} from "./recording-match";

export const recordingLinksBatchSize = musicBrainzResourceLimit / 2;
export type CatalogRecordingSearch = {
	videoId: string;
	title: string;
	sourceTitle: string;
	durationMs: number;
	artists: string[];
};
type RecordingHint = { id: string; source: "youtube_url" | "metadata" };
type FetchMusicBrainz = (url: string, timeoutMs: number) => Promise<Response>;
const linksCache = new LruCache<string, { ids: string[]; expiresAt: number }>(
	5_000,
);
const searchCache = new LruCache<string, { id?: string; expiresAt: number }>(
	5_000,
);
const requestedLinks = new Map<string, Promise<void>>();
const requestedSearches = new Map<string, Promise<void>>();
const cacheMs = 5 * 60_000;
const requestIntervalMs = 1_000;
let nextRequestAt = 0;
let cooldownUntil = 0;
let queue = Promise.resolve();

export function catalogMusicBrainzResumeAt() {
	return cooldownUntil;
}

function musicBrainzRetryDelay(response: Response) {
	const retryAfter = response.headers.get("Retry-After");
	if (!retryAfter) return;
	const seconds = Number(retryAfter);
	const delay = Number.isFinite(seconds)
		? seconds * 1_000
		: Date.parse(retryAfter) - Date.now();
	if (Number.isFinite(delay)) return Math.max(requestIntervalMs, delay);
}

export async function lookupRecordingLinks(
	ids: readonly string[],
	fetcher: FetchMusicBrainz = fetchMusicBrainz,
) {
	const videoByResource = new Map<string, string>();
	const params = new URLSearchParams({ fmt: "json", inc: "recording-rels" });
	for (const id of new Set(ids)) {
		for (const music of [true, false]) {
			const { resource } = youtubeRecordingLookupParams(id, music);
			params.append("resource", resource);
			videoByResource.set(resource, id);
		}
	}
	if (videoByResource.size > musicBrainzResourceLimit)
		throw new RangeError("MusicBrainz URL batch exceeds its resource limit");
	const recordings = new Map(
		[...new Set(ids)].map((id) => [id, new Set<string>()]),
	);
	if (!recordings.size) return new Map<string, string[]>();
	const response = await fetcher(
		`https://musicbrainz.org/ws/2/url?${params}`,
		4_000,
	);
	if (response.status !== 404) {
		if (!response.ok)
			throw new Error(`MusicBrainz returned ${response.status}`);
		const { urls } = (await response.json()) as {
			urls?: MusicBrainzUrlLookup[];
		};
		if (!Array.isArray(urls))
			throw new Error("MusicBrainz returned an invalid URL lookup");
		for (const url of urls) {
			const id = url.resource && videoByResource.get(url.resource);
			if (!id) continue;
			for (const recording of urlRelationshipIds(url, "recording"))
				recordings.get(id)?.add(recording);
		}
	}
	return new Map([...recordings].map(([id, matches]) => [id, [...matches]]));
}

export async function searchRecordingBatch(
	songs: readonly CatalogRecordingSearch[],
	fetcher: FetchMusicBrainz = fetchMusicBrainz,
) {
	const params = new URLSearchParams({
		fmt: "json",
		limit: "100",
		query: songs
			.map(
				({ title, durationMs, artists }) =>
					`(${recordingSearchQuery(title, durationMs, artists[0])})`,
			)
			.join(" OR "),
	});
	const response = await fetcher(
		`https://musicbrainz.org/ws/2/recording?${params}`,
		4_000,
	);
	if (!response.ok) throw new Error(`MusicBrainz returned ${response.status}`);
	const { count, recordings } = (await response.json()) as {
		count?: number;
		recordings?: MusicBrainzRecording[];
	};
	if (!Array.isArray(recordings))
		throw new Error("MusicBrainz returned an invalid recording search");
	if (typeof count !== "number" || count > recordings.length)
		return new Map<string, string | undefined>();
	return new Map(
		songs.map(({ videoId, title, sourceTitle, durationMs, artists }) => {
			const matches = matchingRecordings(
				recordings,
				title,
				sourceTitle,
				durationMs,
				artists,
			);
			const id =
				matches.length === 1 &&
				matches[0].length &&
				Math.abs(matches[0].length - durationMs) <= 2_000
					? mbid(matches[0].id)
					: undefined;
			return [videoId, id];
		}),
	);
}

function fetchMusicBrainz(url: string, timeoutMs: number) {
	const result = queue.then(async () => {
		if (Date.now() < cooldownUntil)
			throw new Error("MusicBrainz request paused after a provider error");
		let retryAt = 0;
		for (let attempt = 0; ; attempt++) {
			const earliest = Math.max(nextRequestAt, retryAt);
			for (
				let delay = earliest - performance.now();
				delay > 0;
				delay = earliest - performance.now()
			) {
				await new Promise((resolve) => setTimeout(resolve, Math.ceil(delay)));
			}
			nextRequestAt = performance.now() + requestIntervalMs;
			const response = await proxiedFetch(
				url,
				{ "User-Agent": USER_AGENT },
				{ signal: AbortSignal.timeout(timeoutMs) },
			);
			if (response.status !== 429 && response.status !== 503) return response;
			const retryDelay = musicBrainzRetryDelay(response);
			if (attempt || retryDelay === undefined || retryDelay > 5_000) {
				cooldownUntil = Date.now() + (retryDelay ?? 30_000);
				throw new Error(`MusicBrainz returned ${response.status}`);
			}
			retryAt = performance.now() + retryDelay;
		}
	});
	queue = result.then(
		() => undefined,
		() => undefined,
	);
	return result;
}

const providerCache = new LruCache<
	string,
	{ value: unknown; expiresAt: number }
>(512);
const providerRequests = new Map<string, Promise<unknown>>();

export const getCatalogMusicBrainz: MusicBrainzGet = async <T>(
	path: string,
	params: Record<string, string>,
	allowMissing?: boolean,
) => {
	const query = new URLSearchParams({ ...params, fmt: "json" });
	if (params.inc) query.set("inc", params.inc.replaceAll("+", " "));
	const url = `https://musicbrainz.org/ws/2/${path}?${query}`;
	const key = `${url}:${!!allowMissing}`;
	const known = providerCache.get(key);
	if (known && known.expiresAt > Date.now())
		return known.value as T | undefined;
	const pending = providerRequests.get(key);
	if (pending) return (await pending) as T | undefined;
	const request = fetchMusicBrainz(url, 5_000)
		.then(async (response) => {
			if (!response.ok && !(allowMissing && response.status === 404))
				throw new Error(`MusicBrainz returned ${response.status}`);
			const value = response.ok ? ((await response.json()) as T) : undefined;
			providerCache.set(key, { value, expiresAt: Date.now() + cacheMs });
			return value;
		})
		.finally(() => providerRequests.delete(key));
	providerRequests.set(key, request);
	return request;
};

function cachedLinks(videoId: string) {
	const cached = linksCache.get(videoId);
	return cached && cached.expiresAt > Date.now() ? cached.ids : undefined;
}

export function prefetchRecordingHints(
	videoIds: readonly string[],
	searches: readonly CatalogRecordingSearch[],
) {
	if (Date.now() < cooldownUntil) return;
	const batch = [...new Set(videoIds)]
		.filter((id) => !cachedLinks(id) && !requestedLinks.has(id))
		.slice(0, recordingLinksBatchSize);
	if (batch.length) {
		const result = trackCatalogActivity(batch, "musicbrainz", () =>
			lookupRecordingLinks(batch),
		)
			.then((links) => {
				for (const [id, ids] of links)
					linksCache.set(id, { ids, expiresAt: Date.now() + cacheMs });
			})
			.catch(() => undefined);
		for (const id of batch) {
			requestedLinks.set(
				id,
				result.finally(() => requestedLinks.delete(id)),
			);
		}
	}
	const search = searches
		.filter(
			({ videoId }) =>
				!requestedSearches.has(videoId) &&
				(searchCache.get(videoId)?.expiresAt ?? 0) <= Date.now() &&
				(cachedLinks(videoId)?.length === 0 || requestedLinks.has(videoId)),
		)
		.slice(0, 8);
	if (!search.length) return;
	const result = Promise.all(
		search.map(({ videoId }) => requestedLinks.get(videoId)),
	).then(async () => {
		const misses = search.filter(
			({ videoId }) => cachedLinks(videoId)?.length === 0,
		);
		if (!misses.length) return;
		const matches = await trackCatalogActivity(
			misses.map(({ videoId }) => videoId),
			"musicbrainz",
			() => searchRecordingBatch(misses),
		).catch(() => undefined);
		if (matches)
			for (const { videoId } of misses)
				searchCache.set(videoId, {
					id: matches.get(videoId),
					expiresAt: Date.now() + cacheMs,
				});
	});
	for (const { videoId } of search)
		requestedSearches.set(
			videoId,
			result.finally(() => requestedSearches.delete(videoId)),
		);
}

export async function recordingHintFor(
	videoId: string,
): Promise<RecordingHint | undefined> {
	await requestedLinks.get(videoId);
	const links = cachedLinks(videoId);
	if (links?.length === 1) return { id: links[0], source: "youtube_url" };
	if (links?.length !== 0) return;
	await requestedSearches.get(videoId);
	const result = searchCache.get(videoId);
	if (result?.id && result.expiresAt > Date.now())
		return { id: result.id, source: "metadata" };
}

export async function catalogRecordingLinksFor(videoId: string) {
	await requestedLinks.get(videoId);
	return cachedLinks(videoId);
}
