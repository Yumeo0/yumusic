import { mbid } from "./musicbrainz.ts";

export type MusicBrainzRecording = {
	id: string;
	title?: string;
	length?: number;
	disambiguation?: string;
	aliases?: Array<{ name?: string }>;
	"artist-credit"?: Array<{
		name?: string;
		artist?: {
			id?: string;
			name?: string;
			aliases?: Array<{ name?: string; type?: string | null }>;
		};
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

type RecordingArtist = { id?: string; names: Set<string> };

export function matchRecordingArtists(
	recording: MusicBrainzRecording,
	names: string[],
) {
	const artists = new Map<string | number, RecordingArtist>();
	for (const [index, credit] of (recording["artist-credit"] ?? []).entries()) {
		const id = mbid(credit.artist?.id);
		const key = id ?? index;
		const artist = artists.get(key) ?? { id, names: new Set<string>() };
		for (const name of [
			credit.name,
			credit.artist?.name,
			...(credit.artist?.aliases ?? [])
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
	}

	const matches = names.map((name) => {
		const key = catalogIdentityKey(name);
		const candidates = [...artists.values()].filter((artist) =>
			artist.names.has(key),
		);
		return candidates.length === 1 ? candidates[0] : undefined;
	});
	return {
		matches,
		complete: matches.every(Boolean) && new Set(matches).size === artists.size,
	};
}

/** A shared link needs stronger evidence than a best-effort local scrobble. */
export function matchingRecordings(
	candidates: MusicBrainzRecording[],
	title: string,
	sourceTitle: string,
	durationMs: number,
	artistNames: string[],
): MusicBrainzRecording[] {
	const titleKey = catalogIdentityKey(title);
	const expectedArtists = artistNames.filter(catalogIdentityKey);
	if (!titleKey || !expectedArtists.length || durationMs <= 0) return [];
	const durationTolerance = Math.min(7_000, Math.max(3_000, durationMs * 0.04));
	const version = recordingVersion(sourceTitle);
	const matches = new Map<string, MusicBrainzRecording>();
	for (const candidate of candidates) {
		if (
			catalogIdentityKey(candidate.title ?? "") !== titleKey ||
			recordingVersion(
				`${candidate.title ?? ""} ${candidate.disambiguation ?? ""}`,
			) !== version ||
			!candidate.length ||
			Math.abs(candidate.length - durationMs) > durationTolerance
		)
			continue;
		if (matchRecordingArtists(candidate, expectedArtists).complete)
			matches.set(candidate.id, candidate);
	}
	return [...matches.values()];
}
