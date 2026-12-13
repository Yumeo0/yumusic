import { useCallback } from "react";
import type { Song } from "../music/song";
import { catalogSongDisplayTitle } from "../music/song-title-metadata";
import { useCatalogArtist } from "../music/use-catalog-artist";
import { useSettings } from "../stores/settings";
import { displayArtistName } from "./title";

export function useArtistDisplayName(
	name: string,
	channelId?: string,
	alternativeNames?: string[],
	canonicalName?: string,
) {
	const [settings] = useSettings();
	const artist = useCatalogArtist(canonicalName ? undefined : channelId);
	const identity = artist?.verifiedAt ? artist : undefined;
	return displayArtistName(
		name,
		settings.titleMode,
		identity?.alternativeNames ??
			alternativeNames ??
			(artist ? [artist.name ?? "", ...(artist.alternativeNames ?? [])] : []),
		canonicalName ?? identity?.name,
		artist,
	);
}

/** Settings-bound title formatter for plain-string display sites. */
export function useDisplayTitle(): (song: Song) => string {
	const [settings] = useSettings();
	return useCallback(
		(song) =>
			catalogSongDisplayTitle(song, settings.titleMode, settings.cleanTitles),
		[settings.cleanTitles, settings.titleMode],
	);
}
