import type { Song } from "./song";

/** Reuse search text across keystrokes while the song and title settings stay the same. */
export function createPlaylistSearch(displayTitle: (song: Song) => string) {
	const cache = new WeakMap<Song, { fields: string[]; formatted?: string }>();
	return (song: Song, query: string) => {
		let entry = cache.get(song);
		if (!entry) {
			const fields = [
				song.title,
				song.artist,
				...(song.alternativeTitles ?? []),
				...(song.artists ?? []).flatMap((artist) => [
					artist.name,
					artist.canonicalName,
					...(artist.alternativeNames ?? []),
				]),
			]
				.filter((text): text is string => !!text)
				.map((text) => text.toLowerCase());
			entry = { fields };
			cache.set(song, entry);
		}
		if (entry.fields.some((text) => text.includes(query))) return true;
		// Cleaning a raw YouTube title is expensive. Only do it on a miss.
		entry.formatted ??= displayTitle(song).toLowerCase();
		return entry.formatted.includes(query);
	};
}
