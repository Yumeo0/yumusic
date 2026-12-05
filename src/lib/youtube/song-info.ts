import { catalogNeedsEnrichment, getCatalogTrack } from "@/lib/music/catalog";
import { prioritizeCatalogVideo } from "@/lib/music/catalog-browse";
import type { Song } from "@/lib/music/song";
import { biggestThumb, formatDuration, hiResThumb } from "@/lib/utils/utils";
import { rememberCatalogYouTubeVideo } from "./catalog-source";
import { getYoutubeClient } from "./client-session";
import { rememberSongDescription } from "./song-description";
import { getTrackMeta } from "./track-meta";

/** A pasted link's song plus the album metadata resolved for it. */
export interface SongPreview {
	song: Song;
	album?: { name: string; id?: string };
}

/** Uploader channels are named "<Artist> - Topic"; drop that suffix. */
function cleanAuthor(name: string | null | undefined): string | undefined {
	const cleaned = name?.replace(/\s*-\s*Topic$/i, "").trim();
	return cleaned || undefined;
}

/**
 * Full song data for a pasted video link: the player response supplies the
 * artwork, length and description, and the up-next queue supplies the artist
 * entities with their channel ids (a plain uploader name is the fallback).
 * The uploader's original oEmbed title beats the player title, which can be
 * locale-influenced. The preview subscribes to the same catalog as playback.
 * A music video previews as the album track it resolves
 * to, since that is what playback will use. Resolves to null when neither
 * source can load the video (private, deleted, …).
 */
export async function getSongPreview(
	videoId: string,
): Promise<SongPreview | null> {
	const catalog = getCatalogTrack(videoId);
	const client = await getYoutubeClient();
	const meta = await getTrackMeta(
		videoId,
		catalog.then((track) => track?.titleMetadata?.sourceTitle),
	);
	// A music video resolves to its album track: the preview shows what will
	// be played — the song — not the video.
	const version = meta?.songVersion ?? null;
	const basic = version
		? null
		: await client
				.getBasicInfo(videoId)
				.then((info) => {
					if (info.basic_info.id === videoId) rememberCatalogYouTubeVideo(info);
					return info.basic_info;
				})
				.catch(() => null);
	if (!basic && !meta) return null;

	const description = version ? undefined : basic?.short_description?.trim();
	if (description) rememberSongDescription(videoId, description);

	const author = cleanAuthor(basic?.author);
	const artists: Array<{ name: string; id?: string }> = version?.artists?.length
		? version.artists
		: meta?.artists && meta.artists.length > 0
			? meta.artists
			: author
				? [
						{
							name: author,
							id: basic?.channel_id?.startsWith("UC")
								? basic.channel_id
								: undefined,
						},
					]
				: [];
	const song: Song = {
		id: version?.id ?? videoId,
		title:
			version?.title ?? meta?.originalTitle ?? basic?.title ?? "Unknown Title",
		artist:
			artists
				.map((artist) => artist.name)
				.filter(Boolean)
				.join(", ") || "Unknown Artist",
		artistId: artists.find((artist) => artist.id)?.id,
		artists: artists.length > 0 ? artists : undefined,
		thumbnail:
			version?.thumbnail ??
			hiResThumb(biggestThumb(basic?.thumbnail)?.url) ??
			`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
		duration:
			version?.duration ??
			(basic?.duration ? formatDuration(basic.duration) : undefined),
		// No release behind the video: its title is the uploader's own string.
		upload: version ? undefined : meta ? !meta.album : undefined,
		description,
	};
	const track = await (song.id === videoId
		? catalog
		: getCatalogTrack(song.id));
	if (
		basic?.is_private !== true &&
		basic?.is_unlisted !== true &&
		catalogNeedsEnrichment(track)
	)
		prioritizeCatalogVideo(song.id);
	return {
		song,
		album: version?.album ?? meta?.album,
	};
}
