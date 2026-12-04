import { splitDualTitle } from "../utils/title";
import type { WrappedListen } from "./history";
import { addDays, localDay, parseLocalDay, type WrappedRange } from "./range";
import type { WrappedSection } from "./sections";

export type Count = { label: string; count: number };
const HABITS_PREVIEW_LIMIT = 3;

export interface Track {
	id: string;
	label: string;
	credit: string;
	trackName?: string;
	alternateTitle?: string;
	titleFromYouTube: boolean;
	cover?: string;
	recording?: string;
	videoId?: string;
	count: number;
	timedListens: number;
	first: number;
	last: number;
}

interface RankedCredit {
	id: string;
	label?: string;
	alternateName?: string;
	count: number;
	credit?: string;
	cover?: string;
	listeningSeconds?: number;
	trackCounts: Map<string, number>;
}

export interface RankedEntity
	extends Omit<RankedCredit, "label" | "trackCounts"> {
	label: string;
	tracks: number;
	favorite?: string;
	favoriteId?: string;
	topTracks?: { id: string; count: number }[];
}

function normalized(value: string) {
	return value.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
}

function trackAlias(listen: WrappedListen) {
	return JSON.stringify([
		normalized(listen.trackName || listen.title),
		normalized(listen.credit),
	]);
}

function albumAlias(listen: WrappedListen) {
	return listen.album
		? JSON.stringify([normalized(listen.album), normalized(listen.credit)])
		: undefined;
}

function rememberAlias(
	aliases: Map<string, string | null>,
	key: string,
	id: string,
) {
	if (!aliases.has(key)) aliases.set(key, id);
	else if (aliases.get(key) !== id) aliases.set(key, null);
}

function bump<K>(counts: Map<K, number>, key: K, amount = 1) {
	counts.set(key, (counts.get(key) ?? 0) + amount);
}

export function mostPlayed<T extends Count>(a: T, b: T) {
	return b.count - a.count || a.label.localeCompare(b.label);
}

export function mostListeningTime(a: RankedEntity, b: RankedEntity) {
	return (
		(b.listeningSeconds ?? -1) - (a.listeningSeconds ?? -1) || mostPlayed(a, b)
	);
}

function recordPlay(
	ranking: Map<string, RankedCredit>,
	entry: Omit<RankedCredit, "count" | "trackCounts">,
	trackId: string | undefined,
	seconds: number | undefined,
) {
	let row = ranking.get(entry.id);
	if (!row) {
		row = { ...entry, count: 0, trackCounts: new Map() };
		ranking.set(entry.id, row);
	}
	row.count++;
	if (seconds !== undefined)
		row.listeningSeconds = (row.listeningSeconds ?? 0) + seconds;
	row.cover ??= entry.cover;
	row.label ??= entry.label;
	row.alternateName ??= entry.alternateName;
	if (trackId) bump(row.trackCounts, trackId);
}

function peak<K>(counts: Map<K, number>) {
	let best: { key: K; count: number } | undefined;
	for (const [key, count] of counts) {
		if (!best || count > best.count || (count === best.count && key < best.key))
			best = { key, count };
	}
	return best;
}

export function wrappedTrackIds(listens: WrappedListen[]) {
	const aliases = new Map<string, string | null>();
	for (const listen of listens) {
		if (listen.recording)
			rememberAlias(aliases, trackAlias(listen), listen.recording);
	}
	return (listen: WrappedListen) => {
		if (!listen.title) return undefined;
		const alias = trackAlias(listen);
		const recording = listen.recording ?? aliases.get(alias) ?? undefined;
		return {
			id: recording ? `recording:${recording}` : `title:${alias}`,
			recording,
		};
	};
}

function countRows(values: Map<string, number>): Count[] {
	return Array.from(values, ([label, count]) => ({ label, count }));
}

function longestStreak(days: string[]) {
	let previous: string | undefined;
	let first = "";
	let length = 0;
	let best: { start: string; end: string; length: number } | undefined;
	for (const day of days) {
		const date = parseLocalDay(day);
		if (!date) continue;
		if (localDay(addDays(date, -1)) === previous) length++;
		else {
			first = day;
			length = 1;
		}
		if (!best || length > best.length)
			best = { start: first, end: day, length };
		previous = day;
	}
	return best;
}

function activity(
	days: Map<string, number>,
	range: WrappedRange,
	firstDay: string | undefined,
) {
	const start = parseLocalDay(range.from ?? firstDay ?? range.through);
	const end = parseLocalDay(range.through);
	if (!start || !end) return { unit: "day", rows: [] as Count[] };
	// Compute calendar distance independently of daylight-saving changes.
	const daySpan =
		(Date.parse(range.through) - Date.parse(localDay(start))) / 86_400_000;
	if (daySpan <= 62) {
		const rows: Count[] = [];
		for (let day = start; day <= end; day = addDays(day, 1)) {
			const label = localDay(day);
			rows.push({ label, count: days.get(label) ?? 0 });
		}
		return { unit: "day", rows };
	}
	const months = daySpan <= 3 * 366;
	const unit = months ? "month" : "year";
	const counts = new Map<string, number>();
	for (let year = start.getFullYear(); year <= end.getFullYear(); year++) {
		if (!months) counts.set(String(year), 0);
		else {
			for (let month = 0; month < 12; month++) {
				if (year === start.getFullYear() && month < start.getMonth()) continue;
				if (year === end.getFullYear() && month > end.getMonth()) break;
				counts.set(`${year}-${String(month + 1).padStart(2, "0")}`, 0);
			}
		}
	}
	for (const [day, count] of days)
		bump(counts, day.slice(0, months ? 7 : 4), count);
	return { unit, rows: countRows(counts) };
}

export function makeRecap(
	listens: WrappedListen[],
	range: WrappedRange,
	sections: WrappedSection[],
	fallbackDurations?: ReadonlyMap<string, number>,
) {
	const trackOf = wrappedTrackIds(listens);
	const knownDurations = new Map<string, number>();
	for (const listen of listens) {
		const duration = listen.durationSeconds;
		if (!duration || !Number.isFinite(duration) || duration <= 0) continue;
		const id = trackOf(listen)?.id;
		if (id && !knownDurations.has(id)) knownDurations.set(id, duration);
	}
	const artistAliases = new Map<string, string | null>();
	const releaseGroups = new Map<string, string | null>();
	const albumAliases = new Map<string, string | null>();
	for (const listen of listens) {
		if (listen.release && listen.group)
			rememberAlias(releaseGroups, listen.release, listen.group);
		for (const artist of listen.artists) {
			if (artist.mbid)
				rememberAlias(artistAliases, normalized(artist.name), artist.mbid);
		}
	}
	for (const listen of listens) {
		const alias = albumAlias(listen);
		const group =
			listen.group ?? (listen.release && releaseGroups.get(listen.release));
		if (alias && group) rememberAlias(albumAliases, alias, group);
	}

	const tracks = new Map<string, Track>();
	const artists = new Map<string, RankedCredit>();
	const albums = new Map<string, RankedCredit>();
	const days = new Map<string, number>();
	const weekdays = Array<number>(7).fill(0);
	const hours = Array<number>(24).fill(0);
	const dayTracks = new Map<string, Map<string, number>>();
	const monthTracks = new Map<string, Map<string, number>>();
	const hourTracks = Array.from(
		{ length: 24 },
		() => new Map<string, number>(),
	);
	const needHabits = sections.includes("habits");
	const needRepeat = sections.includes("repeat");
	let albumPlays = 0;
	let listeningSeconds = 0;
	let timedListens = 0;
	for (const listen of listens) {
		const date = new Date(listen.at * 1_000);
		const day = localDay(date);
		bump(days, day);
		weekdays[(date.getDay() + 6) % 7]++;
		hours[date.getHours()]++;

		const identity = trackOf(listen);
		const trackId = identity?.id;
		const duration =
			listen.durationSeconds ??
			(trackId
				? (knownDurations.get(trackId) ?? fallbackDurations?.get(trackId))
				: undefined);
		const seconds = listen.playedSeconds ?? duration;
		const measured =
			seconds !== undefined && Number.isFinite(seconds) && seconds >= 0
				? seconds
				: undefined;
		if (measured !== undefined) {
			listeningSeconds += measured;
			timedListens++;
		}
		if (trackId) {
			let track = tracks.get(trackId);
			if (!track) {
				track = {
					id: trackId,
					label: listen.title,
					credit: listen.credit,
					trackName: listen.trackName || undefined,
					titleFromYouTube: listen.titleFromYouTube ?? false,
					recording: identity.recording,
					count: 0,
					timedListens: 0,
					first: listen.at,
					last: listen.at,
				};
				tracks.set(trackId, track);
			}
			if (
				listen.recording &&
				(track.titleFromYouTube || !listen.titleFromYouTube)
			) {
				track.label = listen.title;
				track.titleFromYouTube = listen.titleFromYouTube ?? false;
			}
			track.trackName ??= listen.trackName || undefined;
			track.cover ??= listen.cover;
			track.videoId ??= listen.videoId;
			track.count++;
			if (measured !== undefined) track.timedListens++;
			track.first = Math.min(track.first, listen.at);
			track.last = Math.max(track.last, listen.at);
			if (needHabits) bump(hourTracks[date.getHours()], trackId);
			if (needRepeat) {
				for (const [buckets, key] of [
					[dayTracks, day],
					[monthTracks, day.slice(0, 7)],
				] as const) {
					let counts = buckets.get(key);
					if (!counts) {
						counts = new Map();
						buckets.set(key, counts);
					}
					bump(counts, trackId);
				}
			}
		}

		const credited = new Set<string>();
		for (const artist of listen.artists) {
			const alias = normalized(artist.name);
			const id = artist.mbid ?? artistAliases.get(alias) ?? `name:${alias}`;
			if (credited.has(id)) continue;
			credited.add(id);
			recordPlay(
				artists,
				{ id, label: artist.name, alternateName: artist.alternateName },
				trackId,
				measured,
			);
		}

		if (listen.album || listen.group || listen.release) {
			const alias = albumAlias(listen);
			const group =
				listen.group ??
				(listen.release && releaseGroups.get(listen.release)) ??
				(alias && albumAliases.get(alias));
			const id = group
				? `group:${group}`
				: listen.release
					? `release:${listen.release}`
					: `album:${alias}`;
			recordPlay(
				albums,
				{ id, label: listen.album, credit: listen.credit, cover: listen.cover },
				trackId,
				measured,
			);
			const entry = albums.get(id);
			if (
				entry?.label &&
				!entry.alternateName &&
				listen.album &&
				(splitDualTitle(`${entry.label} // ${listen.album}`, true) ||
					splitDualTitle(`${listen.album} // ${entry.label}`, true))
			) {
				entry.alternateName = listen.album;
			}
			albumPlays++;
		}
	}

	function rank(entries: Map<string, RankedCredit>): RankedEntity[] {
		return Array.from(entries.values(), ({ trackCounts, ...entry }) => {
			const favorite = peak(trackCounts);
			return {
				...entry,
				label: entry.label ?? "Unknown album",
				tracks: trackCounts.size,
				favorite: favorite && tracks.get(favorite.key)?.label,
				favoriteId: favorite?.key,
			};
		}).sort(mostListeningTime);
	}
	const rankedAlbums = rank(albums);
	if (sections.includes("albums")) {
		for (const album of rankedAlbums.slice(0, 5)) {
			const counts = albums.get(album.id)?.trackCounts;
			if (counts?.size)
				album.topTracks = Array.from(counts, ([id, count]) => ({ id, count }))
					.sort((a, b) => b.count - a.count || (a.id < b.id ? -1 : 1))
					.slice(0, 3);
		}
	}
	const songs = Array.from(tracks.values()).sort(mostPlayed);
	const activeDates = Array.from(days.keys()).sort();
	const monthlyFavorites = Array.from(monthTracks)
		.flatMap(([month, counts]) => {
			const best = peak(counts);
			const track = best && tracks.get(best.key);
			return best && track ? [{ month, track, count: best.count }] : [];
		})
		.sort((a, b) => a.month.localeCompare(b.month));
	let replay: { day: string; track: Track; count: number } | undefined;
	for (const [day, counts] of dayTracks) {
		const best = peak(counts);
		const track = best && tracks.get(best.key);
		if (
			track &&
			best.count > 1 &&
			(!replay ||
				best.count > replay.count ||
				(best.count === replay.count && day < replay.day))
		) {
			replay = { day, track, count: best.count };
		}
	}
	const peakHourTracks = hourTracks[hours.indexOf(Math.max(...hours))];
	const peakHourTrackIds = Array.from(peakHourTracks)
		.sort(([a, aCount], [b, bCount]) => bCount - aCount || (a < b ? -1 : 1))
		.slice(0, HABITS_PREVIEW_LIMIT)
		.map(([id]) => id);
	const habitsTrackIds = needHabits
		? [
				...new Set([
					...peakHourTrackIds,
					...songs.slice(0, HABITS_PREVIEW_LIMIT).map(({ id }) => id),
				]),
			].slice(0, HABITS_PREVIEW_LIMIT)
		: [];
	return {
		total: listens.length,
		listeningSeconds,
		timedListens,
		songs,
		artists: rank(artists),
		albums: rankedAlbums,
		albumPlays,
		activeDays: days.size,
		busiest: peak(days),
		streak: longestStreak(activeDates),
		activity: activity(days, range, activeDates[0]),
		weekdays,
		hours,
		habitsTrackIds,
		monthlyFavorites,
		replay,
		topTenPlays: songs
			.slice(0, 10)
			.reduce((sum, track) => sum + track.count, 0),
	};
}

export type WrappedRecap = ReturnType<typeof makeRecap>;
