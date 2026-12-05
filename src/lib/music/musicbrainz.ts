export function mbid(value: unknown): string | undefined {
	return typeof value === "string" &&
		/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)
		? value.toLowerCase()
		: undefined;
}

export type MusicBrainzUrlLookup = {
	relations?: {
		recording?: { id?: string };
		artist?: { id?: string };
	}[];
};

export function youtubeRecordingLookupParams(videoId: string) {
	return {
		resource: `https://www.youtube.com/watch?v=${videoId}`,
		inc: "recording-rels",
	};
}

export function urlRelationshipIds(
	lookup: MusicBrainzUrlLookup | undefined,
	kind: "recording" | "artist",
) {
	return [
		...new Set(
			(lookup?.relations ?? []).flatMap(
				(relation) => mbid(relation[kind]?.id) ?? [],
			),
		),
	];
}
