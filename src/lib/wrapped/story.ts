import {
	GENRE_STOP_LIMIT,
	RARE_LISTENER_LIMIT,
	type WrappedInsights,
} from "./insights";
import type { Count, RankedEntity, Track, WrappedRecap } from "./recap";
import { WRAPPED_SECTIONS, type WrappedSection } from "./sections";

const number = new Intl.NumberFormat(undefined);
const percent = new Intl.NumberFormat(undefined, {
	style: "percent",
	maximumFractionDigits: 1,
});
const plays = (value: number) =>
	`${number.format(value)} ${value === 1 ? "play" : "plays"}`;

export type WrappedAlbum = Pick<
	RankedEntity,
	"id" | "label" | "credit" | "favorite"
>;

export type WrappedGenreStop = Count & { id: string; tracks: Track[] };

export type WrappedChapter = {
	id: WrappedSection | "opening" | "finale";
	label: string;
	headline: string;
	caption?: string;
	tone: "paper" | "night" | "bright";
	art?: string;
	track?: Track;
	alternateTracks?: Track[];
	album?: WrappedAlbum;
	metrics?: { label: string; value: string }[];
	ranking?: (Count & { id: string; note?: string; cover?: string })[];
	chart?: Count[];
	genreRoute?: { stops: WrappedGenreStop[]; classified: number };
	meter?: number;
};

const sectionTones: Record<WrappedSection, WrappedChapter["tone"]> = {
	overview: "bright",
	songs: "paper",
	artists: "night",
	albums: "paper",
	genres: "bright",
	rarity: "night",
	habits: "night",
	repeat: "bright",
	eras: "paper",
};

export const WRAPPED_FADE_SECONDS = 1.5;
const PREVIEW_TAIL_SECONDS = WRAPPED_FADE_SECONDS + 1;
const HABITS_PREVIEW_LIMIT = 3;

export function wrappedChapterDuration(chapter: WrappedChapter) {
	return chapter.id === "opening" || chapter.id === "finale" ? 10_000 : 13_000;
}

export type WrappedCue = {
	key: string;
	tracks: Track[];
	album?: WrappedAlbum;
	seconds: number;
	fullTrack?: boolean;
	avoidSongId?: string;
};

function trackKey(track: Track | undefined) {
	return track?.videoId || track?.id;
}

export function nextGenreCue(
	stop: WrappedGenreStop,
	request: number,
	previousTrackId: string | undefined,
	currentSongId: string | undefined,
): WrappedCue {
	const start = stop.tracks.findIndex(({ id }) => id === previousTrackId) + 1;
	return {
		key: `genre:${stop.id}:${request}`,
		tracks: [...stop.tracks.slice(start), ...stop.tracks.slice(0, start)],
		seconds: 0,
		fullTrack: true,
		avoidSongId: stop.tracks.length > 1 ? currentSongId : undefined,
	};
}

export function wrappedSoundtrack(chapters: WrappedChapter[]) {
	let run: WrappedCue | undefined;
	const cues = chapters.map((chapter) => {
		const { track, alternateTracks = [], album } = chapter;
		const primary = trackKey(track);
		if (!track && !album) {
			run = undefined;
			return undefined;
		}
		const tracks = track ? [track, ...alternateTracks] : [];
		const seconds = wrappedChapterDuration(chapter) / 1000;
		if (
			run &&
			trackKey(run.tracks[0]) === primary &&
			run.album?.id === album?.id
		) {
			// A fallback must represent every chapter that shares this excerpt.
			run.tracks = run.tracks.filter((candidate) =>
				tracks.some((item) => trackKey(item) === trackKey(candidate)),
			);
			run.seconds += seconds;
		} else {
			run = {
				key: `${chapter.id}:${primary ?? album?.id}`,
				tracks,
				album,
				seconds: seconds + PREVIEW_TAIL_SECONDS,
			};
		}
		return run;
	});
	// If consecutive cues resolve to the same song, the first deck keeps
	// playing. Buffer enough audio even when only one cue has album fallbacks.
	for (let index = cues.length - 2; index >= 0; index--) {
		const cue = cues[index];
		const next = cues[index + 1];
		const primary = trackKey(cue?.tracks[0]);
		if (
			cue &&
			next &&
			cue !== next &&
			primary &&
			primary === trackKey(next.tracks[0])
		) {
			cue.seconds += next.seconds - PREVIEW_TAIL_SECONDS;
		}
	}
	const finale = chapters.at(-1)?.id === "finale" ? cues.at(-1) : undefined;
	if (finale) {
		const encoreTracks = new Set(finale.tracks.map(trackKey));
		for (const cue of new Set(cues)) {
			if (
				cue &&
				(cue === finale ||
					(cue.album && cue.album.id === finale.album?.id) ||
					cue.tracks.some((track) => encoreTracks.has(trackKey(track))))
			) {
				cue.fullTrack = true;
			}
		}
	}
	return cues;
}

export function wrappedChapters(
	username: string,
	recap: WrappedRecap,
	insights: WrappedInsights,
	sections: WrappedSection[],
	legacy: { genreTracks?: Map<string, string[]>; eras?: string[] } = {},
	timezone?: string,
): WrappedChapter[] {
	const top = recap.songs[0];
	const byId = new Map(recap.songs.map((track) => [track.id, track]));
	function tracksFor(ids: string[] | undefined) {
		return Array.isArray(ids)
			? ids.flatMap((id) => {
					const song = byId.get(id);
					return song ? [song] : [];
				})
			: [];
	}
	const withCues = (chapter: WrappedChapter, ids: string[] | undefined) => {
		const [track, ...alternateTracks] = tracksFor(ids);
		chapter.track = track;
		chapter.alternateTracks = alternateTracks;
	};
	const pages: WrappedChapter[] = [
		{
			id: "opening",
			label: "Opening",
			headline: `${username}’s Wrapped`,
			caption: recap.total ? undefined : "No listens in this range",
			tone: "night",
			art: sections.includes("songs") ? top?.cover : undefined,
			track: top,
		},
	];
	if (!recap.total) return pages;
	const selected = WRAPPED_SECTIONS.filter(({ id }) => sections.includes(id));
	for (const section of selected) {
		const base: WrappedChapter = {
			id: section.id,
			label: section.title,
			headline: section.title,
			tone: sectionTones[section.id],
		};
		switch (section.id) {
			case "overview":
				base.track = top;
				base.headline = number.format(recap.total);
				base.caption = recap.total === 1 ? "song played" : "songs played";
				base.metrics = [
					{
						label: "Different songs",
						value: number.format(recap.songs.length),
					},
					{
						label: "Artists heard",
						value: number.format(recap.artists.length),
					},
					{ label: "Listening days", value: number.format(recap.activeDays) },
				];
				break;
			case "songs":
				if (!top) break;
				base.headline = top.label;
				base.caption = top.credit
					? `${top.credit} · ${plays(top.count)}`
					: plays(top.count);
				base.art = top.cover;
				base.track = top;
				base.ranking = recap.songs
					.slice(1, 5)
					.map((song) => ({ ...song, note: song.credit }));
				break;
			case "artists":
			case "albums": {
				const ranks = recap[section.id];
				const winner = ranks[0];
				if (!winner) {
					base.caption =
						"There was too little information to rank this section.";
					break;
				}
				base.headline = winner.label;
				base.caption = winner.credit
					? `${winner.credit} · ${plays(winner.count)}`
					: plays(winner.count);
				const credit = (winner.credit || winner.label).toLowerCase();
				// Older album ranks can carry a different track's credit on compilations.
				const matches =
					!winner.favoriteId && winner.favorite
						? recap.songs.filter(
								({ label, credit: artist }) =>
									label === winner.favorite &&
									(section.id === "albums" ||
										artist.toLowerCase() === credit ||
										artist
											.toLowerCase()
											.split(/[,;&]/)
											.some((name) => name.trim() === credit)),
							)
						: [];
				const favorite = winner.favoriteId
					? byId.get(winner.favoriteId)
					: matches.length === 1
						? matches[0]
						: undefined;
				base.track = favorite;
				if (section.id === "albums" && winner.label !== "Unknown album") {
					const { id, label, credit, favorite } = winner;
					base.album = { id, label, credit, favorite };
				}
				base.art = winner.cover ?? favorite?.cover;
				base.ranking = ranks
					.slice(1, 5)
					.map((rank) => ({ ...rank, note: rank.credit }));
				break;
			}
			case "genres": {
				const details = insights.genres;
				const leader = details?.genres[0];
				if (!details || !leader) {
					base.caption = "Genre tags were unavailable for these listens.";
					break;
				}
				base.headline = leader.label;
				base.caption = `${percent.format(leader.count / details.classified)} of genre-tagged plays`;
				const leaderTracks =
					details.trackIds ?? legacy.genreTracks?.get(leader.id);
				base.genreRoute = {
					classified: details.classified,
					stops: details.genres
						.slice(0, GENRE_STOP_LIMIT)
						.map(({ id, label, count, trackIds }) => {
							const fallback = legacy.genreTracks?.get(id) ?? [];
							const ids =
								id === leader.id
									? [...(leaderTracks ?? []), ...fallback]
									: fallback;
							const tracks = new Map<string, Track>();
							for (const track of tracksFor(trackIds ?? ids)) {
								const key = track.videoId || track.id;
								if (!tracks.has(key)) tracks.set(key, track);
							}
							return { id, label, count, tracks: [...tracks.values()] };
						}),
				};
				withCues(base, leaderTracks);
				break;
			}
			case "rarity": {
				const taste = insights.rarity;
				const gem =
					taste?.share != null
						? taste.gems.find(
								({ listeners }) => listeners < RARE_LISTENER_LIMIT,
							)
						: taste?.gems[0];
				if (taste?.share != null) {
					base.headline = percent.format(taste.share);
					base.meter = taste.share;
					base.caption =
						"of matched plays went to songs with fewer than 1,000 ListenBrainz listeners";
				} else if (gem) {
					base.headline = gem.track.label;
					base.caption = `Heard by ${number.format(gem.listeners)} on ListenBrainz`;
				} else
					base.caption =
						"There were too few listener counts to rate your taste.";
				base.track = gem?.track;
				base.art = gem?.track.cover;
				break;
			}
			case "habits": {
				const max = Math.max(...recap.hours);
				const peak = recap.hours.indexOf(max);
				const candidates = new Set<string>();
				if (recap.peakHourFavoriteId && byId.has(recap.peakHourFavoriteId))
					candidates.add(recap.peakHourFavoriteId);
				if (peak >= 0) {
					const hour = new Intl.DateTimeFormat("en", {
						timeZone: timezone,
						hour: "2-digit",
						hourCycle: "h23",
					});
					// Older reports retain the first and last play of each song.
					for (const track of recap.songs) {
						if (candidates.size >= HABITS_PREVIEW_LIMIT) break;
						if (
							[track.first, track.last].some((at) => {
								const date = new Date(at * 1000);
								return (
									Number.isFinite(date.getTime()) &&
									Number(hour.format(date)) === peak
								);
							})
						)
							candidates.add(track.id);
					}
					base.headline = new Intl.DateTimeFormat(undefined, {
						hour: "numeric",
					}).format(new Date(2024, 0, 1, peak));
					base.caption = "Your busiest listening hour";
					base.chart = recap.hours.map((count, hour) => ({
						label: `${String(hour).padStart(2, "0")}:00`,
						count,
					}));
				}
				for (const song of recap.songs.slice(0, HABITS_PREVIEW_LIMIT)) {
					if (candidates.size >= HABITS_PREVIEW_LIMIT) break;
					candidates.add(song.id);
				}
				withCues(base, [...candidates]);
				if (recap.streak)
					base.metrics = [
						{
							label: "Longest streak",
							value: `${number.format(recap.streak.length)} ${recap.streak.length === 1 ? "day" : "days"}`,
						},
					];
				break;
			}
			case "repeat":
				if (recap.replay) {
					base.headline = recap.replay.track.label;
					base.caption = `${plays(recap.replay.count)} in one day`;
					base.track = recap.replay.track;
					base.art = recap.replay.track.cover;
				} else base.caption = "Your top ten songs made up the share below.";
				base.metrics = [
					{
						label: "Share of plays in your top ten",
						value: percent.format(recap.topTenPlays / recap.total),
					},
				];
				break;
			case "eras": {
				const decades = insights.eras?.decades;
				if (!decades?.length) {
					base.caption = "Release dates were unavailable for these listens.";
					break;
				}
				base.headline = `The ${decades[0].label}`;
				base.caption = `${plays(decades[0].count)} from your top release decade`;
				base.chart = decades.slice(0, 5);
				withCues(base, insights.eras?.trackIds ?? legacy.eras);
				break;
			}
		}
		pages.push(base);
	}
	const last = pages.at(-1);
	const encore = last?.track ?? (last?.album ? undefined : top);
	pages.push({
		id: "finale",
		label: "Finale",
		headline: "That’s your Wrapped",
		tone: "night",
		art: sections.includes("songs") ? encore?.cover : undefined,
		track: encore,
		alternateTracks: last?.alternateTracks,
		album: last?.album,
	});
	return pages;
}
