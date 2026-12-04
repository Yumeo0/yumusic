import { useCallback } from "react";
import {
	type SongTitleMetadata,
	songDisplayTitle,
	songTitleParts,
} from "../music/song-title-metadata";
import { useSettings } from "../stores/settings";

/**
 * Settings-bound title formatter for plain-string display sites. Pass
 * `upload` for uploader videos whose titles may carry an artist prefix.
 */
export function useDisplayTitle(): (
	title: string,
	upload?: boolean,
	artist?: string,
	metadata?: SongTitleMetadata,
) => string {
	const [settings] = useSettings();
	return useCallback(
		(
			title: string,
			upload = false,
			artist?: string,
			metadata?: SongTitleMetadata,
		) =>
			songDisplayTitle(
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
