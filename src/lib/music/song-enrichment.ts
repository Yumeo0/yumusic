import { applySongDescription } from "@/lib/utils/description";
import { formatArtistName } from "@/lib/utils/title";
import {
	CATALOG_METADATA_VERSION,
	type CatalogArtist,
	type CatalogTrack,
	getCatalogTrack,
	isCatalogChannelId,
	lookupCatalogArtists,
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
	linkedArtists?: Record<string, CatalogArtist>;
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
				({
					name,
					canonicalName,
					youtubeId,
					role,
					alternativeNames,
					musicbrainzId,
				}) => ({
					name,
					id: youtubeId,
					...(canonicalName && { canonicalName }),
					...(role && { role }),
					...(alternativeNames && { alternativeNames }),
					...(musicbrainzId && { musicbrainzId }),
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

export function songArtistChannelIds(song: Song) {
	return [song.artistId, ...(song.artists ?? []).map(({ id }) => id)].filter(
		isCatalogChannelId,
	);
}

export function verifiedCatalogArtistsByChannel(artists: CatalogArtist[]) {
	return Object.fromEntries(
		artists
			.filter(({ verifiedAt, musicbrainzId }) => verifiedAt && musicbrainzId)
			.map((artist) => [artist.channelId, artist] as const),
	);
}

function applyLinkedArtists<S extends Song>(
	song: S,
	linkedArtists?: Record<string, CatalogArtist>,
): S {
	if (!linkedArtists) return song;
	const credits: NonNullable<Song["artists"]> = song.artists?.length
		? song.artists
		: [{ name: song.artist, id: song.artistId }];
	let changed = false;
	const artists = credits.map((credit) => {
		const artist = isCatalogChannelId(credit.id)
			? linkedArtists[credit.id]
			: undefined;
		if (!artist?.musicbrainzId) return credit;
		if (
			credit.musicbrainzId &&
			(credit.musicbrainzId !== artist.musicbrainzId ||
				credit.canonicalName ||
				!artist.name)
		)
			return credit;
		changed = true;
		return {
			...credit,
			musicbrainzId: artist.musicbrainzId,
			...(!credit.canonicalName &&
				artist.name && {
					canonicalName: artist.name,
					alternativeNames: artist.alternativeNames ?? [],
				}),
		};
	});
	return changed ? { ...song, artists } : song;
}

export async function resolveCatalogSongArtists<S extends Song>(song: S) {
	const channelIds = songArtistChannelIds(song);
	if (!channelIds.length) return song;
	const artists = await lookupCatalogArtists({ channelIds }).catch(() => []);
	return applyLinkedArtists(song, verifiedCatalogArtistsByChannel(artists));
}

export async function lookupSongArtistMusicBrainzIds(
	song: Song,
	videoId = song.id,
) {
	const catalog = await getCatalogTrack(videoId);
	const sameVideo = videoId === song.id;
	const credits = catalog?.credits.length
		? catalog.credits.map(({ name, youtubeId, musicbrainzId }) => ({
				id:
					youtubeId ??
					(sameVideo && !catalog.editedAt
						? knownSongArtistChannel(song, name)
						: undefined),
				musicbrainzId,
			}))
		: sameVideo && !catalog?.editedAt
			? song.artists?.length
				? song.artists
				: [{ id: song.artistId, musicbrainzId: undefined }]
			: [];
	const channels = credits
		.filter(({ musicbrainzId }) => !musicbrainzId)
		.map(({ id }) => id)
		.filter(isCatalogChannelId);
	const matches = channels.length
		? await lookupCatalogArtists({ channelIds: channels })
		: [];
	const verified = verifiedCatalogArtistsByChannel(matches);
	return [
		...new Set(
			credits.flatMap(
				({ id, musicbrainzId }) =>
					musicbrainzId ??
					(isCatalogChannelId(id) ? verified[id]?.musicbrainzId : undefined) ??
					[],
			),
		),
	];
}

export function applySongEnrichment<S extends Song>(
	song: S,
	enrichment?: SongEnrichment,
): S {
	if (!enrichment) return song;
	return applyLinkedArtists(
		applySongMetadata(song, enrichment),
		enrichment.linkedArtists,
	);
}

function applySongMetadata<S extends Song>(
	song: S,
	enrichment: SongEnrichment,
): S {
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
