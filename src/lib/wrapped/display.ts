import {
	displayTitle,
	formatArtistName,
	splitDualTitle,
	type TitleMode,
	translatedArtistName,
} from "../utils/title";
import type { SavedWrappedCue } from "./highlights";
import type { RankedEntity, Track, WrappedRecap } from "./recap";

const whole = new Intl.NumberFormat(undefined);

export function wrappedYouTubeTitle(
	title: string,
	artist?: string,
	upload?: boolean,
	mode: TitleMode = "original",
) {
	return displayTitle(title, mode, true, artist, upload) || title;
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
		return {
			name,
			alternate: otherName(name, candidate) ?? otherName(name, other),
		};
	}
	return { name };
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

export function wrappedTrackLabel(track: Track, mode: TitleMode) {
	return wrappedDisplayLabel(wrappedTrackNames(track), mode);
}

export function wrappedArtistLabel(
	artist: Pick<RankedEntity, "label" | "alternateName">,
	mode: TitleMode,
) {
	return wrappedDisplayLabel(wrappedArtistNames(artist), mode);
}

export function wrappedArtistCredit(label: string, mode: TitleMode) {
	const names = wrappedArtistNames({ label });
	return names.alternate ? wrappedDisplayLabel(names, mode) : label;
}

export function wrappedRecapWithSoundtrackNames(
	recap: WrappedRecap,
	soundtrack: SavedWrappedCue[],
): WrappedRecap {
	const matched = new Map<string, SavedWrappedCue["song"]>();
	for (const { trackId, song } of soundtrack)
		if (trackId && !matched.has(trackId)) matched.set(trackId, song);
	const addTitle = (track: Track) => {
		const title = matched.get(track.id)?.title;
		return title && !track.alternateTitle
			? { ...track, alternateTitle: title }
			: track;
	};
	const byId = new Map(recap.songs.map((track) => [track.id, track]));
	return {
		...recap,
		songs: recap.songs.map(addTitle),
		artists: recap.artists.map((artist) => {
			if (!artist.favoriteId || wrappedArtistNames(artist).alternate)
				return artist;
			const name = nameKey(formatArtistName(artist.label));
			for (const label of [
				byId.get(artist.favoriteId)?.credit,
				matched.get(artist.favoriteId)?.artist,
			]) {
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
			track: addTitle(recap.replay.track),
		},
		monthlyFavorites: recap.monthlyFavorites.map((row) => ({
			...row,
			track: addTitle(row.track),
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
