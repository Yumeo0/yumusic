import type { TitleMode } from "../utils/title";
import { wrappedAlbumCover, wrappedTrackCover } from "./artwork";
import {
	wrappedArtistNames,
	wrappedCreditFormatter,
	wrappedListeningLabel,
	wrappedNamesForMode,
	wrappedTitleNames,
	wrappedTrackNames,
	wrappedTrackTitle,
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

export const WRAPPED_FADE_SECONDS = 1.1;

export type WrappedCue = {
	key: string;
	tracks: Track[];
	album?: WrappedAlbum;
	avoidSongId?: string;
};

export const wrappedRevealLimits = { songs: 3, artists: 5, albums: 5 } as const;
export type WrappedRankingReveal = keyof typeof wrappedRevealLimits;
export type WrappedRevealCue = { id: string; cue?: WrappedCue };

export function hasWrappedRankingReveal(
	id: WrappedChapter["id"],
): id is WrappedRankingReveal {
	return Object.hasOwn(wrappedRevealLimits, id);
}

function trackKey(track: Track | undefined) {
	return track?.videoId || track?.id;
}

function wrappedAlbumCredit(album: RankedEntity): WrappedAlbum | undefined {
	if (album.label === "Unknown album") return;
	const { id, label, credit, favorite } = album;
	return { id, label, credit, favorite };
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

export function wrappedStorySoundtrack(
	chapters: WrappedChapter[],
	recap: WrappedRecap,
) {
	const chapterCues = wrappedSoundtrack(chapters);
	const reveals: Partial<Record<WrappedRankingReveal, WrappedRevealCue[]>> = {};
	const tracks = new Map(recap.songs.map((song) => [song.id, song]));
	const sectionCueNames = { albums: "album", artists: "artist", songs: "song" };
	const cues = chapters.flatMap(({ id }, chapterIndex) => {
		const winner = chapterCues[chapterIndex];
		if (!hasWrappedRankingReveal(id) || !recap[id].length) return [winner];
		const entries = recap[id].slice(0, wrappedRevealLimits[id]).reverse();
		const reveal = entries.map((entry, index) => {
			if (index === entries.length - 1) return { id: entry.id, cue: winner };
			const track =
				"tracks" in entry ? tracks.get(entry.favoriteId ?? "") : entry;
			const album =
				id === "albums" && "tracks" in entry
					? wrappedAlbumCredit(entry)
					: undefined;
			return {
				id: entry.id,
				cue: (track || album) && {
					key: `${sectionCueNames[id]}-reveal:${entry.id}`,
					tracks: track ? [track] : [],
					album,
				},
			};
		});
		reveals[id] = reveal;
		return reveal.map(({ cue }) => cue);
	});
	return { chapterCues, reveals, cues };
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
	const artistCredit = wrappedCreditFormatter(recap.artists, titleMode);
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
			case "overview": {
				base.track = top;
				const minutes = Math.round(recap.listeningSeconds / 60);
				base.headline = recap.timedListens
					? number.format(minutes)
					: "Listening time unavailable";
				if (recap.timedListens)
					base.caption = minutes === 1 ? "minute listened" : "minutes listened";
				break;
			}
			case "songs":
				if (!top) break;
				({ name: base.headline, alternate: base.alternateName } =
					wrappedNamesForMode(wrappedTrackNames(top), titleMode));
				base.caption = top.credit
					? `${artistCredit(top.credit)} · ${plays(top.count)}`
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
						note: artistCredit(song.credit),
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
				const displayNames = (entry: RankedEntity) =>
					wrappedNamesForMode(
						section.id === "artists"
							? wrappedArtistNames(entry)
							: wrappedTitleNames(entry.label, entry.alternateName),
						titleMode,
					);
				({ name: base.headline, alternate: base.alternateName } =
					displayNames(winner));
				const time = wrappedListeningLabel(winner);
				base.caption = winner.credit
					? `${artistCredit(winner.credit)} · ${time}`
					: time;
				const favorite = winner.favoriteId
					? byId.get(winner.favoriteId)
					: undefined;
				base.track = favorite;
				if (section.id === "albums") base.album = wrappedAlbumCredit(winner);
				base.art =
					section.id === "artists"
						? winner.cover
						: (wrappedAlbumCover(winner) ?? wrappedTrackCover(favorite));
				base.ranking = ranks.slice(1, 5).map((rank) => {
					const { name, alternate } = displayNames(rank);
					return {
						...rank,
						label: name,
						alternateName: alternate,
						note: rank.credit && artistCredit(rank.credit),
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
				const track = gem && (byId.get(gem.track.id) ?? gem.track);
				if (rating && taste?.share != null) {
					base.headline = rating.title;
					base.rarity = rating;
					base.caption = `${percent.format(taste.share)} of matched plays went to songs with fewer than ${number.format(RARE_LISTENER_LIMIT)} ListenBrainz listeners.`;
				} else if (gem && track) {
					const { name, alternate } = wrappedNamesForMode(
						wrappedTrackNames(track),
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
				base.track = track;
				base.art = track?.cover;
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
				const latest = details.newest;
				let newest = byId.get(latest?.trackId ?? "");
				// Earlier snapshots saved the displayed release title without its track ID.
				if (!newest && typeof latest?.title === "string") {
					const title = latest.title.normalize("NFC").trim().toLowerCase();
					const matches = recap.songs.filter(
						(track) =>
							wrappedTrackTitle(track).normalize("NFC").trim().toLowerCase() ===
							title,
					);
					if (matches.length === 1) newest = matches[0];
				}
				withCues(
					base,
					newest
						? [newest.id, ...details.trackIds.filter((id) => id !== newest.id)]
						: details.trackIds,
				);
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
