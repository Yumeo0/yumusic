/**
 * ListenBrainz scrobbling resolves a recording by catalog entry or video URL
 * before using a title and artist search.
 */

import packageJson from "../../../package.json";
import { getCatalogTrack, shouldCheckCatalogMatch } from "../music/catalog";
import {
	contributeCatalogPlayback,
	contributeCatalogRecording,
} from "../music/catalog-browse";
import {
	type MusicBrainzUrlLookup,
	mbid,
	urlRelationshipIds,
	youtubeRecordingLookupParams,
} from "../music/musicbrainz";
import {
	type MusicBrainzRecording as MbRecording,
	recordingScore,
} from "../music/recording-match";
import { LruCache } from "../utils/lru-cache";
import { isVideoId } from "../youtube/youtube.utils";
import {
	LISTENBRAINZ_API,
	ListenBrainzError,
	listenBrainzRequest,
} from "./listenbrainz-api";

const MB_API = "https://musicbrainz.org/ws/2";
const MBID_CACHE_KEY = "yumusic:mbids";
const ARTIST_CACHE_KEY = "yumusic:mb-artists";
const CACHE_MAX = 200;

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

const memoryCache = new LruCache<string, RecordingMbids | null>(CACHE_MAX);
const videoLookups = new Map<string, Promise<RecordingMbids | null>>();
/** Session-scoped negative cache so failed lookups aren't hammered. */
const failedLookups = new LruCache<string, true>(CACHE_MAX);

function readCache<T>(key: string): Record<string, T> {
	try {
		return JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, T>;
	} catch {
		return {};
	}
}

function writeCache<T>(key: string, cache: Record<string, T>) {
	try {
		const entries = Object.entries(cache).slice(-CACHE_MAX);
		localStorage.setItem(key, JSON.stringify(Object.fromEntries(entries)));
	} catch {
		// storage unavailable — memory cache still applies
	}
}

let mbQueue: Promise<unknown> = Promise.resolve();
const MB_SPACING_MS = 1100;
const MB_RETRY_LIMIT = 1;

/** HTTP-level MusicBrainz failure, carrying the status for retry decisions. */
class MbRequestError extends Error {
	status: number;
	constructor(status: number) {
		super(`MusicBrainz ${status}`);
		this.status = status;
	}
}

/**
 * MusicBrainz allows ~1 request/second — serialize with 1.1s spacing. The
 * search server reports load with 503/429; one spaced retry usually gets
 * through, while 4xx query errors are final.
 */
function mbRequest<T>(
	url: string,
	attempt = 0,
	signal?: AbortSignal,
): Promise<T> {
	const run = mbQueue.then(async () => {
		signal?.throwIfAborted();
		const res = await fetch(url, { signal });
		if (!res.ok) throw new MbRequestError(res.status);
		return (await res.json()) as T;
	});
	mbQueue = run.then(
		() => new Promise((resolve) => setTimeout(resolve, MB_SPACING_MS)),
		() => new Promise((resolve) => setTimeout(resolve, MB_SPACING_MS)),
	);
	return run.catch((error) => {
		signal?.throwIfAborted();
		const retriable =
			!(error instanceof MbRequestError) ||
			error.status === 429 ||
			error.status >= 500;
		if (retriable && attempt < MB_RETRY_LIMIT) {
			return mbRequest<T>(url, attempt + 1, signal);
		}
		throw error;
	});
}

const artistEnglishNames = new LruCache<string, string | null>(CACHE_MAX);

export async function musicBrainzEnglishArtistName(
	id: string,
	signal: AbortSignal,
) {
	const cached = artistEnglishNames.get(id);
	if (cached !== undefined) return cached ?? undefined;
	const { aliases } = await mbRequest<{
		aliases?: {
			name?: string;
			locale?: string | null;
			primary?: boolean;
			ended?: boolean;
		}[];
	}>(
		`${MB_API}/artist/${encodeURIComponent(id)}?inc=aliases&fmt=json`,
		0,
		signal,
	);
	const english = aliases?.filter(
		(alias) =>
			alias.name && !alias.ended && /^en(?:[-_]|$)/i.test(alias.locale ?? ""),
	);
	const alias = (english?.find(({ primary }) => primary) ?? english?.[0])?.name;
	artistEnglishNames.set(id, alias ?? null);
	return alias;
}

/** MusicBrainz artist search hit (fields used here). */
interface MbArtist {
	id?: string;
	name?: string;
	"sort-name"?: string;
	score?: number;
	aliases?: Array<{ name?: string }>;
}

const artistMemoryCache = new LruCache<string, string | null>(CACHE_MAX);
/** Session-scoped negative cache for artist searches without a hit. */
const artistFailures = new LruCache<string, true>(CACHE_MAX);

/** Folds a name for comparison: lowercase, no spaces, punctuation or symbols. */
function foldName(text: string): string {
	return text.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
}

/**
 * Token signature of a name: lowercase words, sorted — so word order and
 * punctuation don't matter ("Nakuru Aitsuki" ≡ "Aitsuki, Nakuru").
 */
function tokenKey(text: string): string {
	return text
		.split(/[\s\p{P}\p{S}]+/u)
		.map((token) => token.toLowerCase())
		.filter(Boolean)
		.sort()
		.join(" ");
}

/** Whether a hit carries the searched name as its name, sort name or alias. */
function artistMatches(
	artist: MbArtist,
	folded: string,
	tokens: string,
): boolean {
	const names = [
		artist.name,
		artist["sort-name"],
		...(artist.aliases ?? []).map((alias) => alias.name),
	];
	return names.some(
		(name) =>
			name !== undefined &&
			(foldName(name) === folded || tokenKey(name) === tokens),
	);
}

/**
 * Whether the artist's external links carry the searched name. MusicBrainz
 * also matches artists through their linked profiles ("Exsy" finds えくしい
 * via "twitter.com/exsy_ugoemo", "soundcloud.com/exsy-4767898") without
 * exposing an alias, which is how such artists can still be corroborated.
 */
async function artistLinkedToName(
	id: string,
	folded: string,
): Promise<boolean> {
	const data = await mbRequest<{
		relations?: Array<{ url?: { resource?: string } }>;
	}>(`${MB_API}/artist/${id}?inc=url-rels&fmt=json`);
	return (data.relations ?? []).some((relation) =>
		foldName(relation.url?.resource ?? "").includes(folded),
	);
}

/**
 * Resolves the name MusicBrainz credits an artist under. The queue's credit
 * is often a romanization or alias ("Sakamata Chloe") while recording credits
 * carry the original-language name ("沙花叉クロヱ"), and the recording query's
 * `artist:` field only matches the credit. A hit counts when the searched
 * name equals the artist's name, sort name or an alias — word order and
 * punctuation ignored, so "Nakuru Aitsuki" matches the alias "Aitsuki
 * Nakuru" — or when the top hit's linked profiles carry the name, so an
 * unrelated top result can't redirect the recording search. Results are
 * cached in localStorage; resolves to null when nothing matches.
 */
async function findArtistName(artistName: string): Promise<string | null> {
	const folded = foldName(artistName);
	if (folded === "") return null;
	const tokens = tokenKey(artistName);
	const memory = artistMemoryCache.get(folded);
	if (memory !== undefined) return memory;
	if (artistFailures.has(folded)) return null;
	const stored = readCache<string>(ARTIST_CACHE_KEY)[folded];
	if (stored) {
		artistMemoryCache.set(folded, stored);
		return stored;
	}
	const data = await mbRequest<{ artists?: MbArtist[] }>(
		`${MB_API}/artist?query=${encodeURIComponent(artistName)}&fmt=json&limit=5`,
	);
	let pick: MbArtist | undefined;
	let bestScore = -Number.MAX_SAFE_INTEGER;
	for (const artist of data.artists ?? []) {
		if (!artistMatches(artist, folded, tokens)) continue;
		const score = artist.score ?? 0;
		if (score > bestScore) {
			bestScore = score;
			pick = artist;
		}
	}
	// No name/alias match: MB's top relevance may still be right through the
	// artist's linked profiles, but only that link evidence makes it usable
	// (scores alone are not trustworthy: "加猫 のか" returns 猫 シ Corp. at 100).
	if (!pick) {
		const top = data.artists?.[0];
		if (top?.id && (await artistLinkedToName(top.id, folded))) pick = top;
	}
	const name = pick?.name?.trim() || null;
	if (!name) {
		artistMemoryCache.set(folded, null);
		artistFailures.set(folded, true);
		return null;
	}
	artistMemoryCache.set(folded, name);
	const cache = readCache<string>(ARTIST_CACHE_KEY);
	cache[folded] = name;
	writeCache(ARTIST_CACHE_KEY, cache);
	return name;
}

/**
 * Whether the recording's artist credit names one of the wanted artists.
 * Wanted names are split ("A & B", "A, B") and compared folded, so spacing
 * and punctuation differences ("加猫 のか" / "加猫のか") don't matter, and a
 * credit carrying decoration ("Apricot (Froot)") still matches "Apricot".
 */
function creditsArtist(rec: MbRecording, names: string[]): boolean {
	const wanted = names
		.flatMap((name) => name.split(/\s*[、，,]\s*|\s*&\s+/u))
		.map(foldName)
		.filter((name) => name !== "");
	if (wanted.length === 0) return false;
	return (rec["artist-credit"] ?? []).some((credit) => {
		const credited = foldName(credit.name ?? credit.artist?.name ?? "");
		if (credited === "") return false;
		return wanted.some(
			(name) =>
				credited === name ||
				(name.length >= 3 && credited.includes(name)) ||
				(credited.length >= 3 && name.includes(credited)),
		);
	});
}

function rememberRecording(key: string, pick: MbRecording): RecordingMbids {
	const ids = {
		recording: pick.id,
		artists: (pick["artist-credit"] ?? [])
			.map((credit) => credit.artist?.id)
			.filter((id): id is string => Boolean(id)),
		release: pick.releases?.[0]?.id,
	};
	memoryCache.set(key, ids);
	const cache = readCache<RecordingMbids>(MBID_CACHE_KEY);
	cache[key] = ids;
	writeCache(MBID_CACHE_KEY, cache);
	return ids;
}

async function lookupVideoRecording(
	videoId: string,
	key: string,
): Promise<RecordingMbids | null> {
	const params = new URLSearchParams({
		...youtubeRecordingLookupParams(videoId),
		fmt: "json",
	});
	let linked: MusicBrainzUrlLookup;
	try {
		linked = await mbRequest<MusicBrainzUrlLookup>(
			`${MB_API}/url?${params}`,
			0,
			AbortSignal.timeout(5_000),
		);
	} catch (error) {
		if (error instanceof MbRequestError && error.status === 404)
			memoryCache.set(key, null);
		return null;
	}

	const [recording, ...otherIds] = urlRelationshipIds(linked, "recording");
	if (!recording || otherIds.length) {
		memoryCache.set(key, null);
		return null;
	}

	const details = await mbRequest<MbRecording>(
		`${MB_API}/recording/${recording}?inc=artist-credits+releases&fmt=json`,
		0,
		AbortSignal.timeout(5_000),
	).catch(() => undefined);
	if (!details || mbid(details.id) !== recording) return { recording };
	return rememberRecording(key, details);
}

/** Finds a scrobble's recording by catalog entry, then by exact URL, then by text. */
export async function findRecording(
	trackName: string,
	artistName: string,
	durationSec: number,
	featuringArtists: string[] = [],
	videoId?: string,
): Promise<RecordingMbids | null> {
	const key =
		`${artistName}::${trackName}::${[...featuringArtists].sort().join(",")}`.toLowerCase();
	const memory = memoryCache.get(key);
	const stored = readCache<RecordingMbids>(MBID_CACHE_KEY);
	const catalogVideoId = isVideoId(videoId) ? videoId : undefined;
	const videoKey = catalogVideoId ? `video:${catalogVideoId}` : undefined;
	const cachedVideo = videoKey ? memoryCache.get(videoKey) : undefined;
	const exactVideo =
		videoKey && cachedVideo === undefined ? stored[videoKey] : cachedVideo;
	const linked = catalogVideoId
		? await getCatalogTrack(catalogVideoId).catch(() => null)
		: null;
	if (catalogVideoId) {
		if (linked?.recording) {
			if (!linked.recordingCheckedAt)
				void contributeCatalogPlayback(catalogVideoId);
			const local =
				exactVideo?.recording === linked.recording
					? exactVideo
					: (memory ?? stored[key]);
			const sameRecording =
				local?.recording === linked.recording ? local : undefined;
			const artists = [
				...new Set([
					...(linked.credits ?? []).flatMap(
						({ musicbrainzId }) => musicbrainzId ?? [],
					),
					...(linked.artist?.musicbrainzId
						? [linked.artist.musicbrainzId]
						: []),
					...(!linked.editedAt ? (sameRecording?.artists ?? []) : []),
				]),
			];
			return {
				recording: linked.recording,
				...(sameRecording?.release ? { release: sameRecording.release } : {}),
				...(artists.length ? { artists } : {}),
			};
		}
		if (linked?.editedAt) return null;
	}

	let local = exactVideo;
	if (catalogVideoId && videoKey && local === undefined) {
		let pending = videoLookups.get(videoKey);
		if (!pending) {
			pending = lookupVideoRecording(catalogVideoId, videoKey).finally(() =>
				videoLookups.delete(videoKey),
			);
			videoLookups.set(videoKey, pending);
		}
		local = await pending;
	}
	if (!local) {
		local = memory;
		if (local === undefined) {
			if (failedLookups.has(key)) local = null;
			else if (stored[key]) {
				local = stored[key];
				memoryCache.set(key, local);
			} else {
				local = await lookupLocalRecording(
					key,
					trackName,
					artistName,
					durationSec,
					featuringArtists,
				);
			}
		}
	}
	if (catalogVideoId) {
		if (local) void contributeCatalogRecording(catalogVideoId, local.recording);
		else if (shouldCheckCatalogMatch(linked?.recordingCheckedAt))
			void contributeCatalogPlayback(catalogVideoId);
	}
	return local ?? null;
}

async function lookupLocalRecording(
	key: string,
	trackName: string,
	artistName: string,
	durationSec: number,
	featuringArtists: string[],
): Promise<RecordingMbids | null> {
	const featsLower = featuringArtists.map((f) => f.toLowerCase());

	try {
		// The recording's artist credit only matches MusicBrainz' canonical
		// name, so the queue credit is resolved first; the raw name stays as
		// a fallback when the resolved one finds nothing. A failed lookup
		// (MusicBrainz busy) is not a "no match": the miss must not be
		// remembered, so the scrobble's own lookup retries.
		let artistLookupFailed = false;
		const resolved = await findArtistName(artistName).catch((error) => {
			artistLookupFailed = true;
			console.warn("[listenbrainz] artist lookup failed:", error);
			return null;
		});
		const artistNames =
			resolved && foldName(resolved) !== foldName(artistName)
				? [resolved, artistName]
				: [artistName];
		/** Remembers a genuine "no match"; a half-finished lookup stays retryable. */
		const rememberMiss = () => {
			if (artistLookupFailed) return;
			failedLookups.set(key, true);
			memoryCache.set(key, null);
		};
		// Fielded queries are precise, but a title the catalog doesn't carry
		// verbatim ("❥ バッドエンドメーカー") finds nothing; the unfielded
		// "title artist" form is what the MusicBrainz search page itself
		// uses, and extra tokens don't stop it from matching.
		const queries = [
			...artistNames.map(
				(name) => `recording:"${trackName}" AND artist:"${name}"`,
			),
			`${trackName} ${artistNames[0]}`,
		];
		let recordings: MbRecording[] = [];
		for (const query of queries) {
			const data = await mbRequest<{ recordings?: MbRecording[] }>(
				`${MB_API}/recording?query=${encodeURIComponent(query)}&fmt=json&limit=5`,
			);
			recordings = data.recordings ?? [];
			if (recordings.length > 0) break;
		}
		if (recordings.length === 0) {
			rememberMiss();
			return null;
		}
		// A recording is only a match when it credits the track's artist: the
		// title search also returns other artists' recordings of the same
		// title (the original, another cover), and when the artist isn't on
		// MusicBrainz at all, linking one of those attaches the wrong MBID.
		const candidates = recordings.filter((rec) =>
			creditsArtist(rec, artistNames),
		);
		if (candidates.length === 0) {
			rememberMiss();
			return null;
		}
		let pick = candidates[0];
		let bestScore = -Number.MAX_SAFE_INTEGER;
		for (const rec of candidates) {
			let score = recordingScore(rec, trackName, durationSec);
			if (featsLower.length > 0) {
				const creditNames = (rec["artist-credit"] ?? [])
					.map((credit) => credit.name ?? credit.artist?.name ?? "")
					.join(" ")
					.toLowerCase();
				for (const feat of featsLower) {
					if (creditNames.includes(feat)) score += 60;
				}
			}
			if (score > bestScore) {
				bestScore = score;
				pick = rec;
			}
		}
		return rememberRecording(key, pick);
	} catch (error) {
		// MusicBrainz busy/failed: resolve to null for this call, but don't
		// remember a miss — the scrobble's own lookup, or the next play,
		// retries instead of staying unlinked for the whole session.
		console.warn("[listenbrainz] MusicBrainz lookup failed:", error);
		return null;
	}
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
