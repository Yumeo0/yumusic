import { catalogIdentityKey } from "./recording-match.ts";

export const CATALOG_METADATA_VERSION = 3;
export const CATALOG_RECORDING_CREDIT_VERSION = 3;
export const CATALOG_RECORDING_MATCH_VERSION = 3;
export const CATALOG_ARTIST_CHANNEL_CHECK_VERSION = 1;
export const CATALOG_SUBMISSION_BATCH_SIZE = 4;
export const WRAPPED_ANALYZER = "harmonix-fold0-v1";
const CATALOG_RECORDING_RETRY_MS = 7 * 24 * 60 * 60_000;

export function shouldCheckCatalogMatch(checkedAt?: string | null): boolean {
	const checkedTime = checkedAt ? Date.parse(checkedAt) : Number.NaN;
	return (
		!Number.isFinite(checkedTime) ||
		Date.now() - checkedTime >= CATALOG_RECORDING_RETRY_MS
	);
}

export function shouldRetryCatalogRecording(
	checkedAt?: string | null,
	matchVersion?: number,
) {
	return (
		matchVersion !== CATALOG_RECORDING_MATCH_VERSION ||
		shouldCheckCatalogMatch(checkedAt)
	);
}

export function unresolvedCatalogArtistChannel(
	artist: {
		musicbrainz_id: string | null;
		youtube_checked_at: string | null;
		youtube_check_version: number | null;
		music_catalog_artist_channels: { verified_at: string | null }[];
	} | null,
) {
	// A direct song credit can have a channel before that channel joins the
	// artist identity and exposes its MusicBrainz aliases in the catalog.
	if (
		artist?.musicbrainz_id &&
		!artist.music_catalog_artist_channels.some(
			({ verified_at }) => verified_at,
		) &&
		((artist.youtube_check_version ?? 0) <
			CATALOG_ARTIST_CHANNEL_CHECK_VERSION ||
			shouldCheckCatalogMatch(artist.youtube_checked_at))
	)
		return artist.musicbrainz_id;
}

export function uncheckedReleaseCredit(
	name: string,
	channelId: string | null | undefined,
	artistId: string | null | undefined,
	checked: readonly string[] = [],
) {
	return (
		!channelId && !artistId && !checked.includes(releaseCreditCheckKey(name))
	);
}

export function affiliatedArtistCredit(name: string) {
	const parts =
		/^(.+?)\s+\(\s*from\s+([^()]+)\s*\)$/iu.exec(name.trim()) ??
		/^(.+?)\s+from\s+(.+)$/iu.exec(name.trim());
	if (!parts) return;
	const [, artist, group] = parts;
	if (catalogIdentityKey(artist) && catalogIdentityKey(group))
		return { artist: artist.trim(), group: group.trim() };
}

export function releaseCreditCheckKey(name: string) {
	const key = catalogIdentityKey(name);
	return affiliatedArtistCredit(name) ? `member:${key}` : key;
}
