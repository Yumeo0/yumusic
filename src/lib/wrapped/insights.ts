import { listenBrainzRequest } from "../services/listenbrainz-api";
import { LruCache } from "../utils/lru-cache";
import { parseDuration } from "../utils/utils";
import {
	getTrackDurations,
	TRACK_DURATION_BATCH_SIZE,
} from "../youtube/search";
import { isVideoId } from "../youtube/youtube.utils";
import { wrappedTrackTitle } from "./display";
import {
	coverUrl,
	mbid,
	type WrappedListen,
	type WrappedProgress,
} from "./history";
import { localDay, type WrappedRange } from "./range";
import {
	type Count,
	makeRecap,
	mostPlayed,
	type Track,
	type WrappedRecap,
	wrappedTrackIds,
} from "./recap";
import type { WrappedSection } from "./sections";

export const RARE_LISTENER_LIMIT = 1_000;
const BATCH_SIZE = 120;
const URL_BATCH_SIZE = 40;
const CUE_LIMIT = 3;
export const GENRE_STOP_LIMIT = 5;
const GENRE_TRACK_LIMIT = 12;

interface Tag {
	genre_mbid?: string;
	tag?: string;
	count?: number;
}

interface Metadata {
	recording?: { first_release_date?: string; length?: number };
	release?: { year?: number; release_group_mbid?: string };
	tag?: { recording?: Tag[]; release_group?: Tag[]; artist?: Tag[] };
}

interface Genre extends Count {
	id: string;
}

export type ReleaseYearCount = { year: number; count: number };

interface AlbumDetails {
	release_group?: { name?: string; caa_id?: number; caa_release_mbid?: string };
}

export class WrappedMetadata {
	recordings = new LruCache<string, Metadata | null>(8_000);
	taggedRecordings = new LruCache<string, Metadata | null>(8_000);
	releaseGroups = new LruCache<string, Metadata | null>(4_000);
	albumDetails = new LruCache<string, AlbumDetails | null>(4_000);
	artists = new LruCache<string, Metadata | null>(4_000);
	listeners = new LruCache<string, number | null>(8_000);
}

async function lookup<T>(
	ids: Iterable<string>,
	cache: Map<string, T | null>,
	batchSize: number,
	request: (batch: string[]) => Promise<Record<string, T | null>>,
	label: string,
	progress: WrappedProgress,
	signal: AbortSignal,
) {
	const data = new Map<string, T>();
	const missing: string[] = [];
	for (const id of new Set(ids)) {
		const value = cache.get(id);
		if (value === undefined) missing.push(id);
		else if (value !== null) data.set(id, value);
	}
	for (let index = 0; index < missing.length; index += batchSize) {
		const batch = missing.slice(index, index + batchSize);
		progress(`${label} (${index + batch.length} of ${missing.length})…`);
		try {
			const result = await request(batch);
			for (const id of batch) {
				const value = result[id] ?? null;
				cache.set(id, value);
				if (value !== null) data.set(id, value);
			}
		} catch {
			signal.throwIfAborted();
			return { data, unavailable: true };
		}
	}
	return { data, unavailable: false };
}

function lookupRecordings(
	ids: Iterable<string>,
	token: string,
	cache: WrappedMetadata,
	progress: WrappedProgress,
	signal: AbortSignal,
	needGenres = false,
) {
	return lookup(
		ids,
		needGenres ? cache.taggedRecordings : cache.recordings,
		BATCH_SIZE,
		async (batch) => {
			const response = await listenBrainzRequest(
				"/metadata/recording/",
				token,
				signal,
				{ recording_mbids: batch, inc: needGenres ? "tag release" : "release" },
			);
			const data = (await response.json()) as Record<string, Metadata>;
			if (needGenres)
				for (const id of batch) cache.recordings.set(id, data[id] ?? null);
			return data;
		},
		"Reading MusicBrainz metadata",
		progress,
		signal,
	);
}

export async function fillListeningTime(
	recap: WrappedRecap,
	token: string,
	cache: WrappedMetadata,
	progress: WrappedProgress,
	signal: AbortSignal,
	history: {
		listens: WrappedListen[];
		range: WrappedRange;
		sections: WrappedSection[];
	},
): Promise<WrappedRecap> {
	const incomplete = recap.songs.filter(
		({ count, timedListens }) => timedListens < count,
	);
	if (!incomplete.length) return recap;
	const recordings = incomplete.flatMap(({ recording }) => {
		const id = mbid(recording);
		return id ? [id] : [];
	});
	const { data } = await lookupRecordings(
		recordings,
		token,
		cache,
		progress,
		signal,
	);
	const lengthOf = (track: Track) => {
		const id = mbid(track.recording);
		const length = id && data.get(id)?.recording?.length;
		return typeof length === "number" && Number.isFinite(length) && length > 0
			? length / 1000
			: 0;
	};
	const videoIds = [
		...new Set(
			incomplete.flatMap((track) =>
				!lengthOf(track) && isVideoId(track.videoId) ? [track.videoId] : [],
			),
		),
	];
	const videoLengths = new Map<string, number>();
	for (
		let index = 0;
		index < videoIds.length;
		index += TRACK_DURATION_BATCH_SIZE
	) {
		const batch = videoIds.slice(index, index + TRACK_DURATION_BATCH_SIZE);
		progress(
			`Reading song lengths (${index + batch.length} of ${videoIds.length})…`,
		);
		try {
			const lengths = await getTrackDurations(batch, signal);
			for (const [id, length] of lengths)
				videoLengths.set(id, parseDuration(length));
		} catch {
			signal.throwIfAborted();
			break;
		}
	}
	const durations = new Map<string, number>();
	for (const track of incomplete) {
		const length =
			lengthOf(track) || (track.videoId && videoLengths.get(track.videoId));
		if (length && length > 0) durations.set(track.id, length);
	}
	return durations.size
		? makeRecap(history.listens, history.range, history.sections, durations)
		: recap;
}

export async function fillAlbumTitles(
	listens: WrappedListen[],
	token: string,
	cache: WrappedMetadata,
	progress: WrappedProgress,
	signal: AbortSignal,
) {
	const titles = new Map<string, string>();
	for (const { group, album } of listens) {
		if (group && album) titles.set(group, album);
	}
	const missing = new Set<string>();
	for (const { group, album } of listens) {
		if (!album && group && !titles.has(group)) missing.add(group);
	}
	const groups = await lookup(
		missing,
		cache.albumDetails,
		URL_BATCH_SIZE,
		async (batch) => {
			const response = await listenBrainzRequest(
				`/metadata/release_group/?inc=release&release_group_mbids=${batch.join(",")}`,
				token,
				signal,
			);
			return (await response.json()) as Record<string, AlbumDetails>;
		},
		"Reading album titles",
		progress,
		signal,
	);
	return listens.map((listen) => {
		if (listen.album || !listen.group) return listen;
		const details = groups.data.get(listen.group)?.release_group;
		const album = titles.get(listen.group) ?? details?.name?.trim();
		return album
			? {
					...listen,
					album,
					cover:
						listen.cover ??
						coverUrl(details?.caa_release_mbid, details?.caa_id),
				}
			: listen;
	});
}

function uniqueGenres(tags: Tag[] | undefined, limit = 3): Genre[] {
	const values = new Map<string, Genre>();
	for (const tag of tags ?? []) {
		const id = tag.genre_mbid;
		const label = tag.tag?.trim();
		if (!id || !label || !tag.count || tag.count < 0) continue;
		const current = values.get(id);
		if (!current || current.count < tag.count)
			values.set(id, { id, label, count: tag.count });
	}
	return Array.from(values.values()).sort(mostPlayed).slice(0, limit);
}

function addGenres(counts: Map<string, Genre>, genres: Genre[]) {
	for (const genre of genres) {
		const count = (counts.get(genre.id)?.count ?? 0) + 1 / genres.length;
		counts.set(genre.id, { id: genre.id, label: genre.label, count });
	}
}

function releaseYear(metadata: Metadata | undefined) {
	const year =
		Number(metadata?.recording?.first_release_date?.slice(0, 4)) ||
		metadata?.release?.year;
	return typeof year === "number" &&
		Number.isInteger(year) &&
		year >= 1000 &&
		year < 3000
		? year
		: undefined;
}

function representativeTracks(
	listens: WrappedListen[],
	trackOf: ReturnType<typeof wrappedTrackIds>,
	weight: (listen: WrappedListen) => number,
) {
	const counts = new Map<string, number>();
	for (const listen of listens) {
		const score = weight(listen);
		if (!score) continue;
		const id = trackOf(listen)?.id;
		if (id) counts.set(id, (counts.get(id) ?? 0) + score);
	}
	return rankTracks(counts, CUE_LIMIT);
}

function rankTracks(counts: Map<string, number>, limit: number) {
	return [...counts]
		.sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
		.slice(0, limit)
		.map(([id]) => id);
}

function buildGenres(
	listens: WrappedListen[],
	trackOf: ReturnType<typeof wrappedTrackIds>,
	resolveGenres: (listen: WrappedListen) => Genre[],
	byYear: boolean,
	unavailable: boolean,
) {
	let classified = 0;
	const counts = new Map<string, Genre>();
	const periods = new Map<
		string,
		{ classified: number; genres: Map<string, Genre> }
	>();
	for (const listen of listens) {
		const genres = resolveGenres(listen);
		if (!genres.length) continue;
		classified++;
		addGenres(counts, genres);
		const key = localDay(new Date(listen.at * 1_000)).slice(0, byYear ? 4 : 7);
		let period = periods.get(key);
		if (!period) {
			period = { classified: 0, genres: new Map() };
			periods.set(key, period);
		}
		period.classified++;
		addGenres(period.genres, genres);
	}
	const ranked = Array.from(counts.values()).sort(mostPlayed);
	const tracksByGenre = new Map(
		ranked
			.slice(0, GENRE_STOP_LIMIT)
			.map(({ id }) => [id, new Map<string, number>()]),
	);
	for (const listen of listens) {
		const genres = resolveGenres(listen);
		if (!genres.length) continue;
		const track = trackOf(listen);
		if (!track) continue;
		for (const { id } of genres) {
			const tracks = tracksByGenre.get(id);
			if (tracks)
				tracks.set(track.id, (tracks.get(track.id) ?? 0) + 1 / genres.length);
		}
	}
	const genres = ranked.map((genre) => {
		const tracks = tracksByGenre.get(genre.id);
		return {
			...genre,
			trackIds: tracks ? rankTracks(tracks, GENRE_TRACK_LIMIT) : [],
		};
	});
	return {
		classified,
		unavailable,
		genres,
		trackIds: genres[0]?.trackIds.slice(0, CUE_LIMIT) ?? [],
		periods: Array.from(periods)
			.filter(([, period]) => period.classified >= 5)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([key, period]) => ({
				key,
				classified: period.classified,
				genre: Array.from(period.genres.values()).sort(mostPlayed)[0],
			})),
	};
}

function buildEras(
	listens: WrappedListen[],
	trackOf: ReturnType<typeof wrappedTrackIds>,
	metadata: Map<string, Metadata>,
	unavailable: boolean,
) {
	let classified = 0;
	let oldest: { year: number; title: string } | undefined;
	let newest: { year: number; title: string; trackId?: string } | undefined;
	let newestDate = "";
	const decades = new Map<number, number>();
	const years = new Map<number, number>();
	for (const listen of listens) {
		const release = listen.recording
			? metadata.get(listen.recording)
			: undefined;
		const year = releaseYear(release);
		if (!year) continue;
		classified++;
		years.set(year, (years.get(year) ?? 0) + 1);
		const decade = Math.floor(year / 10) * 10;
		decades.set(decade, (decades.get(decade) ?? 0) + 1);
		const title =
			(listen.title &&
				wrappedTrackTitle({
					label: listen.title,
					credit: listen.credit,
					titleFromYouTube: listen.titleFromYouTube ?? false,
				})) ||
			listen.album ||
			"Unknown recording";
		if (!oldest || year < oldest.year) oldest = { year, title };
		const firstRelease = release?.recording?.first_release_date;
		const date = firstRelease?.startsWith(String(year))
			? firstRelease
			: String(year);
		if (!newest || date > newestDate) {
			newestDate = date;
			newest = { year, title, trackId: trackOf(listen)?.id };
		}
	}
	const ranked = Array.from(decades, ([year, count]) => ({
		label: `${year}s`,
		count,
	})).sort(mostPlayed);
	const leader = Number.parseInt(ranked[0]?.label ?? "", 10);
	return {
		classified,
		unavailable,
		oldest,
		newest,
		years: Array.from(years, ([year, count]) => ({ year, count })).sort(
			(a, b) => a.year - b.year,
		),
		decades: ranked,
		trackIds: representativeTracks(listens, trackOf, ({ recording }) => {
			const year = recording ? releaseYear(metadata.get(recording)) : undefined;
			return year && year >= leader && year < leader + 10 ? 1 : 0;
		}),
	};
}

function buildRarity(
	songs: Track[],
	total: number,
	audiences: Map<string, number>,
	unavailable: boolean,
) {
	let covered = 0;
	let rare = 0;
	let tracks = 0;
	const gems: { track: Track; listeners: number }[] = [];
	for (const track of songs) {
		const listeners = track.recording
			? audiences.get(track.recording)
			: undefined;
		if (listeners === undefined) continue;
		tracks++;
		covered += track.count;
		if (listeners < RARE_LISTENER_LIMIT) rare += track.count;
		if (track.count >= 2) gems.push({ track, listeners });
	}
	gems.sort(
		(a, b) => a.listeners - b.listeners || mostPlayed(a.track, b.track),
	);
	const share = covered >= total / 2 && tracks >= 5 ? rare / covered : null;
	return {
		share,
		rare,
		covered,
		tracks,
		gems,
		unavailable,
		checkedAt: Date.now(),
	};
}

export async function makeInsights(
	listens: WrappedListen[],
	recap: WrappedRecap,
	sections: WrappedSection[],
	token: string,
	cache: WrappedMetadata,
	progress: WrappedProgress,
	signal: AbortSignal,
) {
	const needGenres = sections.includes("genres");
	const needEras = sections.includes("eras");
	const needRarity = sections.includes("rarity");
	const trackOf = wrappedTrackIds(needGenres || needEras ? listens : []);
	const ids = recap.songs.flatMap(({ recording }) =>
		recording ? [recording] : [],
	);
	const recordings =
		needGenres || needEras
			? await lookupRecordings(ids, token, cache, progress, signal, needGenres)
			: { data: new Map<string, Metadata>(), unavailable: false };
	let genres: ReturnType<typeof buildGenres> | undefined;
	if (needGenres) {
		const recordingGenres = new Map<string, Genre[]>();
		const groupGenres = new Map<string, Genre[]>();
		const creditGenres = new Map<string, Genre[]>();
		for (const [id, metadata] of recordings.data) {
			recordingGenres.set(id, uniqueGenres(metadata.tag?.recording));
			groupGenres.set(id, uniqueGenres(metadata.tag?.release_group));
			creditGenres.set(id, uniqueGenres(metadata.tag?.artist));
		}
		const groupIds = new Set<string>();
		for (const { group, recording } of listens) {
			if (
				group &&
				(!recording ||
					(!recordingGenres.get(recording)?.length &&
						recordings.data.get(recording)?.release?.release_group_mbid !==
							group))
			) {
				groupIds.add(group);
			}
		}
		const groups = await lookup(
			groupIds,
			cache.releaseGroups,
			URL_BATCH_SIZE,
			async (batch) => {
				const response = await listenBrainzRequest(
					`/metadata/release_group/?inc=tag&release_group_mbids=${batch.join(",")}`,
					token,
					signal,
				);
				return (await response.json()) as Record<string, Metadata>;
			},
			"Reading album genres",
			progress,
			signal,
		);
		const groupTags = new Map(
			Array.from(groups.data, ([id, metadata]) => [
				id,
				uniqueGenres(metadata.tag?.release_group),
			]),
		);
		function knownGenres({ recording, group }: WrappedListen) {
			const song = recording ? recordingGenres.get(recording) : undefined;
			if (song?.length) return song;
			const canonicalGroup = recording
				? recordings.data.get(recording)?.release?.release_group_mbid
				: undefined;
			const album =
				group && group !== canonicalGroup
					? groupTags.get(group)
					: recording
						? groupGenres.get(recording)
						: undefined;
			if (album?.length) return album;
			return recording ? creditGenres.get(recording) : undefined;
		}
		const artistIds = new Set<string>();
		for (const listen of listens) {
			if (!knownGenres(listen)?.length) {
				for (const artist of listen.artists)
					if (artist.mbid) artistIds.add(artist.mbid);
			}
		}
		const artists = await lookup(
			artistIds,
			cache.artists,
			URL_BATCH_SIZE,
			async (batch) => {
				const response = await listenBrainzRequest(
					`/metadata/artist/?inc=tag&artist_mbids=${batch.join(",")}`,
					token,
					signal,
				);
				return (await response.json()) as Record<string, Metadata>;
			},
			"Reading artist genres",
			progress,
			signal,
		);
		const fallbackGenres = new Map<string, Genre[]>();
		genres = buildGenres(
			listens,
			trackOf,
			(listen) => {
				const known = knownGenres(listen);
				if (known?.length) return known;
				const ids = listen.artists.flatMap((artist) =>
					artist.mbid ? [artist.mbid] : [],
				);
				if (!ids.length) return [];
				const key = ids.join(",");
				let found = fallbackGenres.get(key);
				if (!found) {
					found = uniqueGenres(
						ids.flatMap((id) => artists.data.get(id)?.tag?.artist ?? []),
					);
					fallbackGenres.set(key, found);
				}
				return found;
			},
			recap.activity.unit === "year",
			recordings.unavailable || groups.unavailable || artists.unavailable,
		);
	}
	const eras = needEras
		? buildEras(listens, trackOf, recordings.data, recordings.unavailable)
		: undefined;
	let rarity: ReturnType<typeof buildRarity> | undefined;
	if (needRarity) {
		const audiences = await lookup(
			ids,
			cache.listeners,
			BATCH_SIZE,
			async (batch) => {
				const response = await listenBrainzRequest(
					"/popularity/recording",
					token,
					signal,
					{ recording_mbids: batch },
				);
				const data = (await response.json()) as {
					recording_mbid: string;
					total_user_count: number | null;
				}[];
				return Object.fromEntries(
					data.map((row) => [
						row.recording_mbid,
						typeof row.total_user_count === "number" &&
						Number.isFinite(row.total_user_count) &&
						row.total_user_count >= 0
							? row.total_user_count
							: null,
					]),
				);
			},
			"Reading ListenBrainz community counts",
			progress,
			signal,
		);
		rarity = buildRarity(
			recap.songs,
			recap.total,
			audiences.data,
			audiences.unavailable,
		);
	}
	return { genres, eras, rarity };
}

export type WrappedInsights = Partial<Awaited<ReturnType<typeof makeInsights>>>;
