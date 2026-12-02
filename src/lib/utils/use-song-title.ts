import { useCallback } from "react";
import { useSettings } from "../stores/settings";
import { displayTitle, formatTitleParts, type TitleCredit } from "./title";

/**
 * Settings-bound title formatter for plain-string display sites. Pass
 * `upload` for uploader videos whose titles may carry an artist prefix.
 */
export function useDisplayTitle(): (
	title: string,
	upload?: boolean,
	artist?: string,
) => string {
	const [settings] = useSettings();
	return useCallback(
		(title: string, upload = false, artist?: string) =>
			displayTitle(
				title,
				settings.titleMode,
				settings.cleanTitles,
				artist,
				upload,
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
) => {
	main: string;
	feats: string[];
	credits: TitleCredit[];
	coverArtists: string[];
} {
	const [settings] = useSettings();
	return useCallback(
		(title: string, artist?: string, upload = false) =>
			formatTitleParts(
				title,
				settings.titleMode,
				settings.cleanTitles,
				artist,
				upload,
			),
		[settings.cleanTitles, settings.titleMode],
	);
}
