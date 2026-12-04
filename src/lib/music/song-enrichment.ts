import { applySongDescription } from "@/lib/utils/description";
import { formatArtistName } from "@/lib/utils/title";
import { CATALOG_METADATA_VERSION, type CatalogTrack } from "./catalog";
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
			artists: track.credits.map(({ name, youtubeId }) => ({
				name,
				id: youtubeId,
			})),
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
		const local = song.artists ?? [{ name: song.artist, id: song.artistId }];
		const artists = catalog.artists?.length
			? catalog.artists.map((credit) => ({
					name: credit.name,
					id: catalog.catalogEditedAt
						? credit.id
						: (credit.id ??
							local.find(
								({ name }) => artistKey(name) === artistKey(credit.name),
							)?.id),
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
