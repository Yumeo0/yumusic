import type { YTNodes } from "youtubei.js/web";
import type { Song } from "../music/song";
import { biggestThumb, hiResThumb } from "../utils/utils";
import {
	artistListOf,
	artistSubtitle,
	isVideoId,
	videoIdOf,
} from "./youtube.utils";

function hasArtistCredit(artists: Array<{ name: string }>): boolean {
	return artists.some((artist) => {
		const name = artist.name?.trim();
		return !!name && !/^unknown artist$/i.test(name);
	});
}

/** Header-level info used for rows that carry no per-track credit or art. */
export interface RowFallback {
	artists?: Array<{ name: string; id?: string }>;
	thumbnail?: string | null;
}

/**
 * Album rows usually omit both the artist and the artwork (the header holds
 * them), so album pages pass those down as a fallback for rows without them.
 */
export function songFromMusicRow(
	item: YTNodes.MusicResponsiveListItem,
	fallback?: RowFallback,
): Song {
	const artists = artistListOf(item);
	const credit =
		fallback?.artists && !hasArtistCredit(artists) ? fallback.artists : artists;
	const rowThumb = biggestThumb(item.thumbnail?.contents)?.url;
	return {
		id: videoIdOf(item),
		title: item.title ?? "Unknown Title",
		artist: credit.map((artist) => artist.name).join(", "),
		artistId: credit.find((artist) => artist.id)?.id,
		artists: credit,
		thumbnail: hiResThumb(rowThumb) || fallback?.thumbnail || "",
		duration: item.duration?.text,
	};
}

/** Music search may return the best match as a card instead of a list row. */
export function songFromMusicCard(
	section: YTNodes.MusicCardShelf,
): Song | undefined {
	const id = section.on_tap?.payload?.videoId;
	if (!isVideoId(id)) return;
	const artists: NonNullable<Song["artists"]> = [];
	let duration: string | undefined;
	for (const run of section.subtitle?.runs ?? []) {
		const text = run.text?.trim();
		if (!text) continue;
		if (/^\d+(?::[0-5]\d)+$/.test(text)) duration = text;
		const browseId =
			"endpoint" in run ? run.endpoint?.payload?.browseId : undefined;
		if (
			browseId?.startsWith("UC") &&
			!artists.some(({ name }) => name === text)
		)
			artists.push({ name: text, id: browseId });
	}
	return {
		id,
		title: section.title?.toString().trim() || "Unknown Title",
		artist:
			artists.map(({ name }) => name).join(", ") ||
			artistSubtitle(section.subtitle?.toString()),
		artistId: artists[0]?.id,
		artists: artists.length ? artists : undefined,
		thumbnail: hiResThumb(biggestThumb(section.thumbnail?.contents)?.url),
		duration,
	};
}
