import { splitFeaturedTitle } from "../utils/title.ts";
import { mbid } from "./musicbrainz.ts";

type MusicBrainzRecordingArtist = {
	id?: string;
	name?: string;
	"sort-name"?: string;
	aliases?: Array<{
		name?: string;
		type?: string | null;
		locale?: string | null;
		primary?: boolean | null;
	}>;
};

export type MusicBrainzRecording = {
	id: string;
	title?: string;
	length?: number;
	disambiguation?: string;
	aliases?: Array<{
		name?: string;
		type?: string | null;
		locale?: string | null;
		primary?: boolean | null;
	}>;
	"artist-credit"?: Array<{
		name?: string;
		artist?: MusicBrainzRecordingArtist;
	}>;
	relations?: Array<{
		type?: string;
		ended?: boolean;
		artist?: MusicBrainzRecordingArtist;
		url?: { resource?: string };
		work?: { relations?: MusicBrainzRecording["relations"] };
	}>;
	releases?: Array<{ id: string }>;
};

const VERSION_QUALIFIER =
	/\b(?:instrumental|karaoke|off[ -]?vocal|a[ -]?capella|a[ -]?cappella|backing[ -]?track|tv[ -]?size|(?:tv|game|movie|short)[ -]?ver(?:sion)?|acoustic|live|remix|demo|tribute|cover|sped[ -]?up|slowed|nightcore|radio edit|extended mix|remaster(?:ed)?)\b/gi;
const LANGUAGE_QUALIFIER =
	/\b(english|japanese|korean|chinese|mandarin)\s+(?:version|ver|cover)\b|(英語|日本語|韓国語|中国語)(?:で|版|バージョン)/giu;
const LANGUAGE_NAMES: Record<string, string> = {
	英語: "english",
	日本語: "japanese",
	韓国語: "korean",
	中国語: "chinese",
};

export function recordingVersion(text: string): string {
	const lower = text.toLowerCase();
	const versions = new Set(
		(lower.match(VERSION_QUALIFIER) ?? []).map((value) =>
			value.replace(/[ -]/g, ""),
		),
	);
	for (const [, english, japanese] of lower.matchAll(LANGUAGE_QUALIFIER))
		versions.add(english ?? LANGUAGE_NAMES[japanese]);
	return [...versions].sort().join(",");
}

export function recordingScore(
	recording: MusicBrainzRecording,
	trackName: string,
	durationSeconds: number,
): number {
	let score = 0;
	const title = (recording.title ?? "").toLowerCase().trim();
	const query = trackName.toLowerCase().trim();
	if (title === query) score += 120;
	else if (title.includes(query) || query.includes(title)) score += 50;
	if (recordingVersion(title) && !recordingVersion(query)) score -= 100;
	if (recording.length !== undefined && durationSeconds > 0) {
		const difference = Math.abs(recording.length - durationSeconds * 1000);
		if (difference <= 3_000) score += 40;
		else score -= Math.min(120, difference / 1000);
	}
	return score;
}

export function catalogIdentityKey(value: string): string {
	return value
		.normalize("NFC")
		.toLowerCase()
		.replace(/[^\p{L}\p{M}\p{N}]+/gu, "");
}

type RecordingArtist = {
	id?: string;
	names: Set<string>;
	shortLegalNames: Set<string>;
};

export function matchRecordingArtists(
	recording: MusicBrainzRecording,
	names: string[],
) {
	const artists = new Map<string | number, RecordingArtist>();
	const billed = new Set<RecordingArtist>();
	const add = (
		key: string | number,
		reference?: MusicBrainzRecordingArtist,
		creditedName?: string,
	) => {
		const artist = artists.get(key) ?? {
			id: mbid(reference?.id),
			names: new Set<string>(),
			shortLegalNames: new Set<string>(),
		};
		for (const { name, type } of reference?.aliases ?? []) {
			if (type !== "Legal name" || !name) continue;
			const parts = name.trim().split(/\s+/u);
			if (parts.length > 2)
				artist.shortLegalNames.add(
					catalogIdentityKey(`${parts[0]} ${parts.at(-1)}`),
				);
		}
		for (const name of [
			creditedName,
			reference?.name,
			reference?.["sort-name"],
			...(reference?.aliases ?? [])
				.filter(
					({ type }) =>
						type === "Artist name" || type === "Legal name" || type === null,
				)
				.map(({ name }) => name),
		]) {
			const nameKey = name && catalogIdentityKey(name);
			if (nameKey) artist.names.add(nameKey);
		}
		artists.set(key, artist);
		return artist;
	};
	for (const [index, credit] of (recording["artist-credit"] ?? []).entries()) {
		billed.add(
			add(mbid(credit.artist?.id) ?? index, credit.artist, credit.name),
		);
	}
	for (const relation of recording.relations ?? []) {
		const id = mbid(relation.artist?.id);
		if (id && relation.type === "vocal" && !relation.ended)
			add(id, relation.artist);
	}

	const keys = names.map(catalogIdentityKey);
	const known = [...artists.values()];
	const exact = keys.map((key) =>
		known.filter((artist) => artist.names.has(key)),
	);
	const corroborated = new Set(
		exact.flatMap((candidates) => (candidates.length === 1 ? candidates : [])),
	);
	const matches = keys.map((key, index) => {
		const candidates = exact[index].length
			? exact[index]
			: known.filter(
					(artist) =>
						billed.has(artist) &&
						corroborated.has(artist) &&
						artist.shortLegalNames.has(key),
				);
		return candidates.length === 1 ? candidates[0] : undefined;
	});
	// Vocal relationships can corroborate an extra source credit. The main billing
	// must still agree, and an uncredited vocalist does not invalidate a match.
	const matched = new Set(matches);
	return {
		matches,
		complete:
			billed.size > 0 &&
			!matched.has(undefined) &&
			[...billed].every((artist) => matched.has(artist)),
	};
}

export function recordingMatchesMetadata(
	candidate: MusicBrainzRecording,
	title: string,
	sourceTitle: string,
	durationMs: number,
) {
	const titleKey = catalogIdentityKey(title);
	const tolerance = Math.min(7_000, Math.max(3_000, durationMs * 0.04));
	return (
		titleKey !== "" &&
		durationMs > 0 &&
		!!candidate.length &&
		[
			candidate.title,
			...(candidate.aliases ?? [])
				.filter(({ type }) => type !== "Search hint")
				.map(({ name }) => name),
		].some(
			(name) =>
				name && catalogIdentityKey(splitFeaturedTitle(name).main) === titleKey,
		) &&
		Math.abs(candidate.length - durationMs) <= tolerance &&
		recordingVersion(
			`${candidate.title ?? ""} ${candidate.disambiguation ?? ""}`,
		) === recordingVersion(sourceTitle)
	);
}

/** A shared link needs stronger evidence than a best-effort local scrobble. */
export function matchingRecordings(
	candidates: MusicBrainzRecording[],
	title: string,
	sourceTitle: string,
	durationMs: number,
	artistNames: string[],
): MusicBrainzRecording[] {
	const expectedArtists = artistNames.filter(catalogIdentityKey);
	if (!expectedArtists.length) return [];
	const matches = new Map<string, MusicBrainzRecording>();
	for (const candidate of candidates) {
		if (
			recordingMatchesMetadata(candidate, title, sourceTitle, durationMs) &&
			matchRecordingArtists(candidate, expectedArtists).complete
		)
			matches.set(candidate.id, candidate);
	}
	return [...matches.values()];
}
