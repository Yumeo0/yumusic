import {
	readSongTitleMetadata,
	type SongTitleMetadata,
	songDisplayTitle,
} from "../music/song-title-metadata";
import {
	displayTitle,
	dualLanguageAlias,
	formatArtistName,
	splitDualTitle,
	type TitleMode,
	translatedArtistName,
} from "../utils/title";
import { wrappedTrackCover } from "./artwork";
import type { SavedWrappedCue } from "./highlights";
import type { RankedEntity, Track, WrappedRecap } from "./recap";

const whole = new Intl.NumberFormat(undefined);

export function wrappedYouTubeTitle(
	title: string,
	artist?: string,
	upload?: boolean,
	mode: TitleMode = "original",
	metadata?: SongTitleMetadata,
) {
	return (
		songDisplayTitle(
			title,
			mode,
			true,
			artist,
			upload,
			readSongTitleMetadata(metadata),
		) || title
	);
}

export function wrappedTrackTitle({
	label,
	credit,
	titleFromYouTube,
}: Pick<Track, "label" | "credit" | "titleFromYouTube">) {
	return titleFromYouTube ? wrappedYouTubeTitle(label, credit) : label;
}

type Names = { name: string; alternate?: string };
const nameKey = (name: string) => name.normalize("NFKC").trim().toLowerCase();

// MusicBrainz artist 130d679a-9a92-4373-8348-0800b6b93a30 and the
// official YouTube channel UCJwGWV914kBlV4dKRn7AEFA. Older listens can
// credit her by name alone, without a MusicBrainz ID or channel link.
const hatsuneMiku = {
	name: "初音ミク",
	alternate: "Hatsune Miku",
	cover:
		"https://yt3.googleusercontent.com/orC7eecctNr-i6oC7piMxlwWGPrdB8UWLVuSo1ccFTe0pVjbFGR6j-NT8bNF4UR1hMVD63Yf=s384-c-k-c0x00ffffff-no-rj",
};

export function knownWrappedArtistProfile(label: string) {
	const key = nameKey(formatArtistName(label));
	if (
		key === nameKey(hatsuneMiku.name) ||
		key === nameKey(hatsuneMiku.alternate)
	)
		return hatsuneMiku;
}

function otherName(name: string, candidate: string) {
	const split = splitDualTitle(candidate);
	if (split) {
		if (nameKey(name) === nameKey(split.original)) return split.translation;
		if (nameKey(name) === nameKey(split.translation)) return split.original;
		return;
	}
	if (splitDualTitle(`${name} // ${candidate}`, true)) return candidate;
	if (splitDualTitle(`${candidate} // ${name}`, true)) return candidate;
}

function distinctLatinName(name: string, candidate: string) {
	return /\p{Script=Latin}/u.test(candidate) &&
		/^[\p{Script=Latin}\p{M}\p{N}\p{P}\p{S}\s]+$/u.test(candidate) &&
		nameKey(name) !== nameKey(candidate)
		? candidate
		: undefined;
}

export function wrappedTrackNames(track: Track): Names {
	const name = wrappedTrackTitle(track);
	const dual = splitDualTitle(name);
	if (dual) return { name: dual.original, alternate: dual.translation };
	for (const raw of [track.label, track.trackName, track.alternateTitle]) {
		if (!raw) continue;
		const cleaned = displayTitle(raw, "both", true, track.credit);
		const alternate = otherName(name, cleaned);
		if (alternate) return { name, alternate };
	}
	if (track.alternateTitle) {
		const candidate = displayTitle(
			track.alternateTitle,
			"translation",
			true,
			track.credit,
		);
		const alternate = distinctLatinName(name, candidate);
		if (alternate) return { name, alternate };
	}
	return { name };
}

export function wrappedArtistNames({
	label,
	alternateName,
}: Pick<RankedEntity, "label" | "alternateName">): Names {
	const name = formatArtistName(label);
	const translation = translatedArtistName(label);
	if (nameKey(name) !== nameKey(translation))
		return { name, alternate: translation };
	if (alternateName) {
		const candidate = formatArtistName(alternateName);
		const other = translatedArtistName(alternateName);
		const alternate =
			otherName(name, candidate) ??
			otherName(name, other) ??
			distinctLatinName(name, other);
		if (alternate) return { name, alternate };
	}
	const known = knownWrappedArtistProfile(label);
	return known ? { name: known.name, alternate: known.alternate } : { name };
}

export function wrappedTitleNames(title: string, alternate?: string): Names {
	const dual = splitDualTitle(title);
	if (dual) return { name: dual.original, alternate: dual.translation };
	return {
		name: title,
		alternate:
			alternate &&
			(otherName(title, alternate) ?? distinctLatinName(title, alternate)),
	};
}

export function wrappedNamesForMode(names: Names, mode: TitleMode): Names {
	if (!names.alternate) return names;
	const { name, alternate } = splitDualTitle(
		`${names.alternate} // ${names.name}`,
		true,
	)
		? { name: names.alternate, alternate: names.name }
		: names;
	if (mode === "original") return { name };
	if (mode === "translation") return { name: alternate ?? name };
	return { name, alternate };
}

function wrappedDisplayLabel(names: Names, mode: TitleMode) {
	const { name, alternate } = wrappedNamesForMode(names, mode);
	return alternate ? `${name} / ${alternate}` : name;
}

export function wrappedTitleLabel(
	title: string,
	mode: TitleMode,
	alternate?: string,
) {
	return wrappedDisplayLabel(wrappedTitleNames(title, alternate), mode);
}

export function wrappedTrackLabel(track: Track, mode: TitleMode) {
	return wrappedDisplayLabel(wrappedTrackNames(track), mode);
}

export function wrappedArtistLabel(
	artist: Pick<RankedEntity, "label" | "alternateName">,
	mode: TitleMode,
) {
	return wrappedDisplayLabel(wrappedArtistNames(artist), mode);
}

export function wrappedCreditFormatter(
	artists: RankedEntity[],
	mode: TitleMode,
) {
	const aliases = new Map<string, Names>();
	for (const artist of artists) {
		const names = wrappedArtistNames(artist);
		if (!names.alternate) continue;
		for (const name of [names.name, names.alternate]) {
			const key = nameKey(name);
			const existing = aliases.get(key);
			if (!existing) aliases.set(key, names);
			else if (
				existing.name !== names.name ||
				existing.alternate !== names.alternate
			)
				aliases.set(key, { name });
		}
	}
	function namesFor(label: string) {
		const parsed = wrappedArtistNames({ label });
		return parsed.alternate
			? parsed
			: (aliases.get(nameKey(parsed.name)) ?? parsed);
	}
	return (label: string) => {
		const parts = label.split(/(,\s+|，\s*|\s+(?:&|＆|×|feat\.?)\s+)/iu);
		const names = namesFor(label);
		if (parts.length === 1 || aliases.has(nameKey(label)))
			return names.alternate ? wrappedDisplayLabel(names, mode) : label;
		return parts
			.map((part, index) => {
				if (index % 2 !== 0) return part;
				const names = namesFor(part);
				return names.alternate ? wrappedDisplayLabel(names, mode) : part;
			})
			.join("");
	};
}

export function wrappedRecapWithSoundtrackNames(
	recap: WrappedRecap,
	soundtrack: SavedWrappedCue[],
): WrappedRecap {
	const matched = new Map<string, SavedWrappedCue["song"]>();
	for (const { trackId, song } of soundtrack)
		if (trackId && !matched.has(trackId)) matched.set(trackId, song);
	const addMetadata = (track: Track) => {
		const song = matched.get(track.id);
		if (!song) return track;
		const pair = dualLanguageAlias(track.label, [
			track.alternateTitle ?? "",
			song.title,
			...(song.alternativeTitles ?? []),
		]);
		const alternateTitle = pair
			? nameKey(pair.original) === nameKey(track.label)
				? pair.translation
				: pair.original
			: (track.alternateTitle ?? song.title);
		const cover =
			track.cover ||
			song.thumbnail ||
			wrappedTrackCover({ ...track, videoId: song.id });
		return {
			...track,
			cover,
			alternateTitle,
		};
	};
	const byId = new Map(recap.songs.map((track) => [track.id, track]));
	return {
		...recap,
		songs: recap.songs.map(addMetadata),
		artists: recap.artists.map((artist) => {
			const known = knownWrappedArtistProfile(artist.label);
			if (known && !artist.cover) artist = { ...artist, cover: known.cover };
			if (!artist.favoriteId || wrappedArtistNames(artist).alternate)
				return artist;
			const name = nameKey(formatArtistName(artist.label));
			const song = matched.get(artist.favoriteId);
			const credits = song?.artists?.filter(
				({ name: credited, alternativeNames }) =>
					[credited, ...(alternativeNames ?? [])].some(
						(label) => nameKey(formatArtistName(label)) === name,
					),
			);
			if (credits?.length === 1) {
				const [{ name: credited, alternativeNames }] = credits;
				const pair = dualLanguageAlias(formatArtistName(artist.label), [
					formatArtistName(credited),
					...(alternativeNames ?? []).map(formatArtistName),
				]);
				if (pair)
					return {
						...artist,
						alternateName:
							nameKey(pair.original) === name
								? pair.translation
								: pair.original,
					};
			}
			for (const label of [byId.get(artist.favoriteId)?.credit, song?.artist]) {
				if (!label) continue;
				const source = wrappedArtistNames({ label });
				if (!source.alternate) continue;
				if (nameKey(source.name) === name)
					return { ...artist, alternateName: source.alternate };
				if (nameKey(source.alternate) === name)
					return { ...artist, alternateName: source.name };
			}
			return artist;
		}),
		replay: recap.replay && {
			...recap.replay,
			track: addMetadata(recap.replay.track),
		},
		monthlyFavorites: recap.monthlyFavorites.map((row) => ({
			...row,
			track: addMetadata(row.track),
		})),
	};
}

export function wrappedListeningLabel({
	listeningSeconds,
}: {
	listeningSeconds?: number;
}) {
	if (
		listeningSeconds === undefined ||
		!Number.isFinite(listeningSeconds) ||
		listeningSeconds < 0
	)
		return "Listening time unavailable";
	const minutes = Math.round(listeningSeconds / 60);
	if (listeningSeconds > 0 && !minutes) return "Less than 1 minute listened";
	return `${whole.format(minutes)} ${minutes === 1 ? "minute" : "minutes"} listened`;
}
