export function mbid(value: unknown): string | undefined {
	return typeof value === "string" &&
		/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)
		? value.toLowerCase()
		: undefined;
}

export type MusicBrainzUrlLookup = {
	resource?: string;
	relations?: {
		ended?: boolean;
		recording?: { id?: string };
		artist?: { id?: string };
	}[];
};

export type MusicBrainzGet = <T>(
	path: string,
	params: Record<string, string>,
	allowMissing?: boolean,
) => Promise<T | undefined>;

export function youtubeRecordingLookupParams(videoId: string, music = false) {
	return {
		resource: `https://${music ? "music" : "www"}.youtube.com/watch?v=${videoId}`,
		inc: "recording-rels",
	};
}

export const musicBrainzResourceLimit = 100;

export function musicBrainzSearchValue(value: string) {
	return `"${value.replace(/["\\]/g, "\\$&")}"`;
}

export function recordingSearchQuery(
	title: string,
	durationMs: number,
	artist: string,
) {
	const duration = `[${Math.max(1, durationMs - 7_000)} TO ${durationMs + 7_000}]`;
	return `+recording:${musicBrainzSearchValue(title)} +dur:${duration} artist:${musicBrainzSearchValue(artist)}^5`;
}

export function urlRelationshipIds(
	lookup: MusicBrainzUrlLookup | undefined,
	kind: "recording" | "artist",
) {
	return [
		...new Set(
			(lookup?.relations ?? []).flatMap((relation) =>
				relation.ended ? [] : (mbid(relation[kind]?.id) ?? []),
			),
		),
	];
}
