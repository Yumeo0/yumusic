import type { TitleMode } from "../utils/title";
import { wrappedAlbumCover, wrappedTrackCover } from "./artwork";
import {
	wrappedArtistCredit,
	wrappedArtistNames,
	wrappedListeningLabel,
	wrappedNamesForMode,
	wrappedTrackNames,
} from "./display";
import {
	GENRE_STOP_LIMIT,
	RARE_LISTENER_LIMIT,
	type WrappedInsights,
} from "./insights";
import { type WrappedListeningDay, wrappedListeningDay } from "./listening-day";
import type { WrappedRange } from "./range";
import { type WrappedRarity, wrappedRarity } from "./rarity";
import type { Count, RankedEntity, Track, WrappedRecap } from "./recap";
import { type ReleaseEras, releaseEras } from "./release-eras";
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
	alternateName?: string;
	caption?: string;
	tone: "paper" | "night" | "bright";
	art?: string;
	track?: Track;
	alternateTracks?: Track[];
	album?: WrappedAlbum;
	metrics?: { label: string; value: string }[];
	ranking?: (Count & {
		id: string;
		note?: string;
		alternateName?: string;
		cover?: string;
		listeningSeconds?: number;
	})[];
	listeningDay?: WrappedListeningDay;
	releaseEras?: ReleaseEras;
	genreRoute?: { stops: WrappedGenreStop[]; classified: number };
	rarity?: WrappedRarity;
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

export type WrappedCue = {
	key: string;
	tracks: Track[];
	album?: WrappedAlbum;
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
		avoidSongId: stop.tracks.length > 1 ? currentSongId : undefined,
	};
}

export function wrappedSoundtrack(chapters: WrappedChapter[]) {
	let run: WrappedCue | undefined;
	return chapters.map((chapter) => {
		const { track, alternateTracks = [], album } = chapter;
		const primary = trackKey(track);
		if (!track && !album) {
			run = undefined;
			return undefined;
		}
		const tracks = track ? [track, ...alternateTracks] : [];
		if (
			run &&
			trackKey(run.tracks[0]) === primary &&
			run.album?.id === album?.id
		) {
			// A fallback must represent every chapter that shares the cue.
			run.tracks = run.tracks.filter((candidate) =>
				tracks.some((item) => trackKey(item) === trackKey(candidate)),
			);
		} else {
			run = {
				key: `${chapter.id}:${primary ?? album?.id}`,
				tracks,
				album,
			};
		}
		return run;
	});
}

export function wrappedChapters(
	username: string,
	recap: WrappedRecap,
	insights: WrappedInsights,
	sections: WrappedSection[],
	range: Pick<WrappedRange, "through">,
	titleMode: TitleMode = "both",
): WrappedChapter[] {
	const top = recap.songs[0];
	const byId = new Map(recap.songs.map((track) => [track.id, track]));
	function tracksFor(ids: string[]) {
		return ids.flatMap((id) => {
			const song = byId.get(id);
			return song ? [song] : [];
		});
	}
	const withCues = (chapter: WrappedChapter, ids: string[]) => {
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
			art: wrappedTrackCover(top),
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
				({ name: base.headline, alternate: base.alternateName } =
					wrappedNamesForMode(wrappedTrackNames(top), titleMode));
				base.caption = top.credit
					? `${wrappedArtistCredit(top.credit, titleMode)} · ${plays(top.count)}`
					: plays(top.count);
				base.art = wrappedTrackCover(top);
				base.track = top;
				base.ranking = recap.songs.slice(1, 5).map((song) => {
					const { name, alternate } = wrappedNamesForMode(
						wrappedTrackNames(song),
						titleMode,
					);
					return {
						...song,
						label: name,
						alternateName: alternate,
						note: wrappedArtistCredit(song.credit, titleMode),
						cover: wrappedTrackCover(song),
					};
				});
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
				if (section.id === "artists") {
					const { name, alternate } = wrappedNamesForMode(
						wrappedArtistNames(winner),
						titleMode,
					);
					base.headline = name;
					base.alternateName = alternate;
				} else base.headline = winner.label;
				const time = wrappedListeningLabel(winner);
				base.caption = winner.credit
					? `${wrappedArtistCredit(winner.credit, titleMode)} · ${time}`
					: time;
				const favorite = winner.favoriteId
					? byId.get(winner.favoriteId)
					: undefined;
				base.track = favorite;
				if (section.id === "albums" && winner.label !== "Unknown album") {
					const { id, label, credit, favorite } = winner;
					base.album = { id, label, credit, favorite };
				}
				base.art =
					section.id === "artists"
						? winner.cover
						: (wrappedAlbumCover(winner) ?? wrappedTrackCover(favorite));
				base.ranking = ranks.slice(1, 5).map((rank) => {
					const { name, alternate } =
						section.id === "artists"
							? wrappedNamesForMode(wrappedArtistNames(rank), titleMode)
							: { name: rank.label, alternate: undefined };
					return {
						...rank,
						label: name,
						alternateName: alternate,
						note: rank.credit && wrappedArtistCredit(rank.credit, titleMode),
						cover:
							section.id === "albums" ? wrappedAlbumCover(rank) : rank.cover,
					};
				});
				break;
			}
			case "genres": {
				const details = insights.genres;
				const leader = details?.genres[0];
				if (!details || !leader || !(details.classified > 0)) {
					base.caption = "Genre tags were unavailable for these listens.";
					break;
				}
				base.caption = `${leader.label} led your genre mix with ${percent.format(leader.count / details.classified)} of genre-tagged listening.`;
				base.genreRoute = {
					classified: details.classified,
					stops: details.genres
						.slice(0, GENRE_STOP_LIMIT)
						.map(({ id, label, count, trackIds }) => {
							const tracks = new Map<string, Track>();
							for (const track of tracksFor(trackIds)) {
								const key = track.videoId || track.id;
								if (!tracks.has(key)) tracks.set(key, track);
							}
							return { id, label, count, tracks: [...tracks.values()] };
						}),
				};
				withCues(base, details.trackIds);
				break;
			}
			case "rarity": {
				const taste = insights.rarity;
				const rating = wrappedRarity(taste?.share);
				const gem =
					taste?.share != null
						? taste.gems.find(
								({ listeners }) => listeners < RARE_LISTENER_LIMIT,
							)
						: taste?.gems[0];
				if (rating && taste?.share != null) {
					base.headline = rating.title;
					base.rarity = rating;
					base.caption = `${percent.format(taste.share)} of matched plays went to songs with fewer than ${number.format(RARE_LISTENER_LIMIT)} ListenBrainz listeners.`;
				} else if (gem) {
					const { name, alternate } = wrappedNamesForMode(
						wrappedTrackNames(gem.track),
						titleMode,
					);
					base.headline = name;
					base.alternateName = alternate;
					base.caption = `Heard by ${number.format(gem.listeners)} on ListenBrainz`;
				} else {
					base.headline = "Still a mystery";
					base.caption =
						"There were too few listener counts to rate your taste.";
				}
				base.track = gem?.track;
				base.art = gem?.track.cover;
				break;
			}
			case "habits": {
				const day = wrappedListeningDay(recap.hours);
				if (day) {
					base.listeningDay = day;
					base.headline = day.title;
					base.caption = day.caption;
				} else
					base.caption = "Listening hours were unavailable for these plays.";
				withCues(base, recap.habitsTrackIds);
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
					const { name, alternate } = wrappedNamesForMode(
						wrappedTrackNames(recap.replay.track),
						titleMode,
					);
					base.headline = name;
					base.alternateName = alternate;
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
				const details = insights.eras;
				const year = Number(range.through.slice(0, 4));
				const eras = releaseEras(details, year);
				base.headline = "Listening Age";
				if (!details || !eras) {
					base.caption = "Release dates were unavailable for these listens.";
					break;
				}
				base.releaseEras = eras;
				if (eras.age !== undefined) base.headline = `Listening Age ${eras.age}`;
				base.caption = eras.caption;
				withCues(base, details.trackIds);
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
