import { useCallback } from "react";
import type { Song } from "../music/song";
import {
	type SongTitleMetadata,
	songDisplayTitle,
	songTitleParts,
} from "../music/song-title-metadata";
import { useCatalogArtist } from "../music/use-catalog-artist";
import { useSettings } from "../stores/settings";
import { displayArtistName } from "./title";

export function useArtistDisplayName(
	name: string,
	channelId?: string,
	alternativeNames?: string[],
) {
	const [settings] = useSettings();
	const artist = useCatalogArtist(alternativeNames ? undefined : channelId);
	return displayArtistName(
		name,
		settings.titleMode,
		alternativeNames ??
			(artist ? [artist.name ?? "", ...(artist.alternativeNames ?? [])] : []),
	);
}

/** Settings-bound title formatter for plain-string display sites. */
export function useDisplayTitle(): (song: Song) => string {
	const [settings] = useSettings();
	return useCallback(
		(song) =>
			songDisplayTitle(
				song.title,
				settings.titleMode,
				settings.cleanTitles,
				song.artist,
				song.upload,
				song.titleMetadata,
				song,
			),
		[settings.cleanTitles, settings.titleMode],
	);
}

/**
 * Settings-bound variant that keeps feats and credits separate.
 */
export function useFormatTitle(): (
	title: string,
	artist?: string,
	upload?: boolean,
	metadata?: SongTitleMetadata,
) => ReturnType<typeof songTitleParts> {
	const [settings] = useSettings();
	return useCallback(
		(
			title: string,
			artist?: string,
			upload = false,
			metadata?: SongTitleMetadata,
		) =>
			songTitleParts(
				title,
				settings.titleMode,
				settings.cleanTitles,
				artist,
				upload,
				metadata,
			),
		[settings.cleanTitles, settings.titleMode],
	);
}
