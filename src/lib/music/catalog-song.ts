import { creditedVideoArtist, formatArtistName } from "../utils/title";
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

const artistKey = (name: string) => catalogIdentityKey(formatArtistName(name));

function localChannels(
	song: Song,
	videoArtist?: ReturnType<typeof creditedVideoArtist>,
) {
	const ids = new Map<string, string>();
	for (const { name, id } of [
		...(song.artists ?? []),
		...(videoArtist ? [videoArtist] : []),
		{ name: song.artist, id: song.artistId },
		...(song.creditIds ?? []),
	]) {
		if (!id) continue;
		const key = artistKey(name);
		if (key && !ids.has(key)) ids.set(key, id);
	}
	return ids;
}

export function provisionalArtistCredits(song: Song): CatalogCredit[] {
	const source = applyCatalogSong(song);
	const { coverArtists, feats } = songTitleParts(
		source.title,
		"both",
		true,
		source.artist,
		source.upload,
	);
	const videoArtist = creditedVideoArtist(source);
	const ids = localChannels(source, videoArtist);
	const names = source.artists?.length
		? source.artists.map(({ name }) => name)
		: [videoArtist?.name ?? source.artist];
	const featured = new Set(feats.map(artistKey));
	const credits = new Map<string, CatalogCredit>();
	let hasPrimary = false;
	for (const name of [...names, ...coverArtists, ...feats]) {
		const label = formatArtistName(name);
		const key = catalogIdentityKey(label);
		if (!key || key === "unknownartist" || credits.has(key)) continue;
		const role = featured.has(key)
			? "featured"
			: hasPrimary
				? "additional"
				: "primary";
		if (role === "primary") hasPrimary = true;
		const youtubeId = ids.get(key);
		credits.set(key, { name: label, role, ...(youtubeId && { youtubeId }) });
	}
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
				artistId,
				canonicalName,
				nameLanguage,
				nameType,
				alternativeNameEntries,
				role,
				alternativeNames,
				musicbrainzId,
			}) => ({
				name,
				id: youtubeId,
				artistId,
				canonicalName,
				nameLanguage,
				nameType,
				alternativeNameEntries,
				role,
				alternativeNames,
				musicbrainzId,
			}),
		);
		return {
			...song,
			title: track.title,
			titleLanguage: track.titleLanguage,
			titleType: track.titleType,
			alternativeTitleEntries: track.alternativeTitleEntries,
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
	const stale =
		song.catalogMetadataVersion != null ||
		song.catalogEditedAt != null ||
		!!song.titleMetadata ||
		!!song.classificationOverride;
	if (!stale && !sourceArtists?.length) return song;
	const local = stale
		? {
				...song,
				artists: song.artists?.map(({ name, id }) => ({ name, id })),
				titleLanguage: undefined,
				titleType: undefined,
				alternativeTitles: undefined,
				alternativeTitleEntries: undefined,
				catalogMetadataVersion: undefined,
				catalogEditedAt: undefined,
				titleMetadata: undefined,
				classificationOverride: undefined,
			}
		: song;
	if (!sourceArtists?.length) return local;
	const ids = localChannels(local);
	const artists = sourceArtists.map((name) => {
		const id = ids.get(artistKey(name));
		return { name, ...(id && { id }) };
	});
	return {
		...local,
		artist: sourceArtists.join(", "),
		artists,
		artistId: artists.find((artist) => artist.id)?.id,
	};
}
