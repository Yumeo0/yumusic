export const CATALOG_METADATA_VERSION = 3;
export const CATALOG_RECORDING_CREDIT_VERSION = 1;
export const WRAPPED_ANALYZER = "harmonix-fold0-v1";
const CATALOG_RECORDING_RETRY_MS = 7 * 24 * 60 * 60_000;

export function shouldCheckCatalogMatch(checkedAt?: string | null): boolean {
	const checkedTime = checkedAt ? Date.parse(checkedAt) : Number.NaN;
	return (
		!Number.isFinite(checkedTime) ||
		Date.now() - checkedTime >= CATALOG_RECORDING_RETRY_MS
	);
}

export function unresolvedCatalogArtistChannel(
	channelId: string | null,
	artist: {
		musicbrainz_id: string | null;
		youtube_checked_at: string | null;
		music_catalog_artist_channels: { verified_at: string | null }[];
	} | null,
) {
	if (
		!channelId &&
		artist?.musicbrainz_id &&
		!artist.music_catalog_artist_channels.some(
			({ verified_at }) => verified_at,
		) &&
		shouldCheckCatalogMatch(artist.youtube_checked_at)
	)
		return artist.musicbrainz_id;
}
