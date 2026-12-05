import {
	expandReleaseArtistCredit,
	readYouTubeReleaseCredit,
} from "../youtube/release-credits";
import {
	type CatalogCredit,
	type CatalogTrack,
	isPublishedCatalogTrack,
} from "./catalog";
import { catalogIdentityKey } from "./recording-match";
import type { Song } from "./song";
import { songTitleParts } from "./song-title-metadata";

export function provisionalArtistCredits(song: Song): CatalogCredit[] {
	const source = applyCatalogSong(song);
	const { coverArtists, feats } = songTitleParts(
		source.title,
		"both",
		true,
		source.artist,
		source.upload,
	);
	const videoArtist = !source.artists?.length && creditedVideoArtist(source);
	const artists = source.artists?.length
		? source.artists
		: [{ name: videoArtist ? videoArtist.name : source.artist }];
	const credits = new Map<string, CatalogCredit>();
	const add = (name: string, role: CatalogCredit["role"]) => {
		const label = formatArtistName(name);
		const key = catalogIdentityKey(label);
		if (key && key !== "unknownartist" && !credits.has(key))
			credits.set(key, { name: label, role });
	};
	for (const { name } of artists) add(name, "additional");
	for (const name of coverArtists) add(name, "additional");
	for (const name of feats) add(name, "featured");
	return [...credits.values()];
}

/** Projects the exact video's published metadata over its playback/listing data. */
export function applyCatalogSong<S extends Song>(
	song: S,
	track?: CatalogTrack | null,
): S {
	if (track?.videoId === song.id && isPublishedCatalogTrack(track)) {
		const artists = track.credits.map(
			({
				name,
				youtubeId,
				canonicalName,
				role,
				alternativeNames,
				musicbrainzId,
			}) => ({
				name,
				id: youtubeId,
				canonicalName,
				role,
				alternativeNames,
				musicbrainzId,
			}),
		);
		return {
			...song,
			title: track.title,
			alternativeTitles: track.alternativeTitles,
			artist: track.artistCredit,
			artists,
			artistId: (artists.find(({ role }) => role === "primary") ?? artists[0])
				?.id,
			creditIds: undefined,
			upload: track.upload,
			catalogMetadataVersion: track.metadataVersion,
			catalogEditedAt: track.editedAt,
			titleMetadata: track.titleMetadata,
			classificationOverride: track.classificationOverride,
		};
	}
	// Older playlists, queues and saved reports can contain catalog snapshots.
	// Keep their usable labels while waiting for the current catalog response.
	const sourceArtists = readYouTubeReleaseCredit(
		song.title,
		song.description,
	)?.artists.flatMap(expandReleaseArtistCredit);
	const artist = sourceArtists?.length ? sourceArtists.join(", ") : song.artist;
	if (
		!sourceArtists?.length &&
		!song.artistId &&
		!song.creditIds &&
		!song.catalogMetadataVersion &&
		!song.catalogEditedAt &&
		!song.titleMetadata &&
		!song.classificationOverride &&
		!song.alternativeTitles &&
		!song.artists?.some(
			({ id, musicbrainzId, canonicalName, role, alternativeNames }) =>
				id || musicbrainzId || canonicalName || role || alternativeNames,
		)
	)
		return song;
	return {
		...song,
		artist,
		artistId: undefined,
		artists: sourceArtists?.length
			? sourceArtists.map((name) => ({ name }))
			: song.artists?.map(({ name }) => ({ name })),
		creditIds: undefined,
		alternativeTitles: undefined,
		catalogMetadataVersion: undefined,
		catalogEditedAt: undefined,
		titleMetadata: undefined,
		classificationOverride: undefined,
	};
}

import { creditedVideoArtist, formatArtistName } from "../utils/title";
