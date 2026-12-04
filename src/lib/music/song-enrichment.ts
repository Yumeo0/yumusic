import { applySongDescription } from "@/lib/utils/description";
import { formatArtistName } from "@/lib/utils/title";
import {
	CATALOG_METADATA_VERSION,
	type CatalogTrack,
	isCatalogChannelId,
} from "./catalog";
import type { Song } from "./song";

type CatalogMetadata = Pick<
	Song,
	| "id"
	| "title"
	| "alternativeTitles"
	| "artist"
	| "artists"
	| "catalogMetadataVersion"
	| "catalogEditedAt"
	| "titleMetadata"
	| "classificationOverride"
	| "upload"
>;

export interface SongEnrichment {
	description?: string;
	upload?: boolean;
	catalog?: CatalogMetadata;
}

export function catalogSongEnrichment(
	track: CatalogTrack | null | undefined,
): SongEnrichment | undefined {
	if (
		!track ||
		(track.metadataVersion !== CATALOG_METADATA_VERSION && !track.editedAt)
	)
		return;
	return {
		catalog: {
			id: track.videoId,
			title: track.title,
			alternativeTitles: track.alternativeTitles,
			artist: track.artistCredit,
			artists: track.credits.map(
				({ name, youtubeId, role, alternativeNames }) => ({
					name,
					id: youtubeId,
					...(role && { role }),
					...(alternativeNames && { alternativeNames }),
				}),
			),
			catalogMetadataVersion: track.metadataVersion,
			catalogEditedAt: track.editedAt,
			titleMetadata: track.titleMetadata,
			classificationOverride: track.classificationOverride,
			upload: track.upload,
		},
	};
}

const artistKey = (name: string) =>
	formatArtistName(name).normalize("NFC").toLowerCase();

/** Recover the channel from the song's YouTube credits when the name is unambiguous. */
export function knownSongArtistChannel(song: Song, name: string) {
	const key = artistKey(name);
	if (!key) return;
	const channels = new Set<string>();
	for (const credit of [
		...(song.artists ?? []),
		{ name: song.artist, id: song.artistId },
		...(song.creditIds ?? []),
	]) {
		if (isCatalogChannelId(credit.id) && artistKey(credit.name) === key)
			channels.add(credit.id);
	}
	return channels.size === 1 ? channels.values().next().value : undefined;
}

export function applySongEnrichment<S extends Song>(
	song: S,
	enrichment?: SongEnrichment,
): S {
	if (!enrichment) return song;
	const { catalog } = enrichment;
	const description = song.description || enrichment.description;
	const upload = song.upload ?? enrichment.upload;
	if (
		catalog?.id === song.id &&
		(catalog.catalogMetadataVersion === CATALOG_METADATA_VERSION ||
			catalog.catalogEditedAt)
	) {
		const artists = catalog.artists?.length
			? catalog.artists.map((credit) => ({
					...credit,
					id: catalog.catalogEditedAt
						? credit.id
						: (credit.id ?? knownSongArtistChannel(song, credit.name)),
				}))
			: song.artists;
		const artist = catalog.artist || song.artist;
		return {
			...song,
			title: catalog.title,
			alternativeTitles: catalog.alternativeTitles,
			artist,
			artists,
			artistId: catalog.artists?.length
				? artists?.find(({ id }) => id)?.id
				: song.artistId,
			description,
			upload: catalog.upload ?? upload,
			catalogMetadataVersion: catalog.catalogMetadataVersion,
			catalogEditedAt: catalog.catalogEditedAt,
			titleMetadata: catalog.titleMetadata,
			classificationOverride: catalog.classificationOverride,
		};
	}
	if (
		song.catalogMetadataVersion === CATALOG_METADATA_VERSION ||
		song.catalogEditedAt
	) {
		return description !== song.description || upload !== song.upload
			? { ...song, description, upload }
			: song;
	}
	const described = applySongDescription(song, description);
	return upload !== described.upload ? { ...described, upload } : described;
}
