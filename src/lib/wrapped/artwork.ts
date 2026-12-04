import { isVideoId } from "../youtube/youtube.utils";
import { mbid } from "./history";
import type { RankedEntity, Track, WrappedRecap } from "./recap";
import type { WrappedChapter } from "./story";

const archiveThumbnail =
	/^(https:\/\/coverartarchive\.org\/release(?:-group)?\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\/(?:front|\d+))-(?:250|500|1200)\.jpg$/i;

export function wrappedCoverSources(
	cover: string,
	pixelRatio: number,
): string[] {
	const prefix = cover.match(archiveThumbnail)?.[1];
	if (!prefix) return [cover];
	const sizes = pixelRatio > 1 ? [1200, 500, 250] : [500, 250];
	return sizes.map((size) => `${prefix}-${size}.jpg`);
}

export function showsRecord({ id, art, rarity }: WrappedChapter) {
	return (
		id === "songs" || id === "repeat" || (id === "rarity" && !!art && !rarity)
	);
}

export function wrappedTrackCover(track: Track | undefined) {
	if (track?.cover) return track.cover;
	if (isVideoId(track?.videoId))
		return `https://i.ytimg.com/vi/${track.videoId}/hqdefault.jpg`;
}

export function wrappedAlbumCover({
	id,
	cover,
}: Pick<RankedEntity, "id" | "cover">) {
	if (cover) return cover;
	const [kind, identifier] = id.split(":");
	const entity = mbid(identifier);
	if (entity && (kind === "group" || kind === "release"))
		return `https://coverartarchive.org/${kind === "group" ? "release-group" : "release"}/${entity}/front-250.jpg`;
}

export function wrappedAlbumSleeveCovers(
	album: RankedEntity,
	favorite?: Track,
) {
	const cover = wrappedAlbumCover(album);
	const fallback = wrappedTrackCover(favorite);
	return [
		cover ?? fallback,
		cover && cover !== fallback ? fallback : undefined,
	] as const;
}

export function wrappedChapterCovers({
	id,
	art,
	track,
	ranking,
	rarity,
}: WrappedChapter) {
	return rarity
		? []
		: [
				art,
				wrappedTrackCover(track),
				...(id === "albums"
					? (ranking?.slice(0, 2).map(({ cover }) => cover) ?? [])
					: []),
			].filter((cover): cover is string => !!cover);
}

export function wrappedSummaryCovers({ songs, albums }: WrappedRecap) {
	const songCovers = songs.slice(0, 5).map(wrappedTrackCover);
	const albumCovers = albums.slice(0, 3).map(wrappedAlbumCover);
	return [
		...new Set(
			[
				songCovers[0],
				albumCovers[0],
				...songCovers.slice(1),
				...albumCovers.slice(1),
			].filter((cover): cover is string => !!cover),
		),
	];
}
