import type { SongArtistRole } from "./song-artist-role.ts";
import type {
	SongClassification,
	SongTitleMetadata,
} from "./song-title-metadata.ts";

export interface Song {
	id: string;
	title: string;
	alternativeTitles?: string[];
	artist: string;
	/** Room username that added this particular queue entry. */
	addedBy?: string;
	/** Channel id (UC…) of the primary artist, when known */
	artistId?: string;
	/** All artists with their channel IDs, MusicBrainz IDs and billing roles, when known */
	artists?: Array<{
		name: string;
		canonicalName?: string;
		id?: string;
		musicbrainzId?: string;
		role?: SongArtistRole;
		alternativeNames?: string[];
	}>;
	thumbnail: string;
	duration?: string;
	/** Uploader description; its credits refine the title and artist. */
	description?: string;
	/** Version of the shared title and credits applied for this video. */
	catalogMetadataVersion?: number;
	catalogEditedAt?: string;
	titleMetadata?: SongTitleMetadata;
	classificationOverride?: SongClassification;
	/**
	 * Uploader video without a music release behind it (no album). A plain
	 * "Artist - Song" title such as "かめりあ - Towards the Horizon" stays whole.
	 * Undefined means "not checked" (normal parsing).
	 */
	upload?: boolean;
	/**
	 * Channel ids for credited names from the description ("Vocal：湊あくあ"
	 * next to a channel link), so featured performers link their artist page
	 * like the primary artist does.
	 */
	creditIds?: Array<{ name: string; id: string }>;
}
