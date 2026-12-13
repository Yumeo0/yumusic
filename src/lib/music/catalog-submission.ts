import {
	type CatalogArtistNameEntry,
	type CatalogArtistNameType,
	type CatalogMusicBrainzAlias,
	type CatalogTitleEntry,
	type CatalogTitleType,
	catalogAliases,
	MAX_CATALOG_ALIAS_LENGTH,
	MAX_CATALOG_ALIASES,
	normalizeCatalogLanguage,
	normalizeCatalogNameEntries,
	readCatalogArtistNameType,
	readCatalogNameEntries,
	readCatalogTitleType,
	readMusicBrainzAliases,
} from "./catalog-aliases.ts";
import {
	CATALOG_METADATA_VERSION,
	CATALOG_RECORDING_CREDIT_VERSION,
	CATALOG_RECORDING_MATCH_VERSION,
	WRAPPED_ANALYZER,
} from "./catalog-policy.ts";
import type { Credit } from "./catalog-resolver.ts";
import { mbid } from "./musicbrainz.ts";
import { readSongArtistRole } from "./song-artist-role.ts";
import {
	readSongTitleMetadata,
	type SongTitleMetadata,
} from "./song-title-metadata.ts";

export const channelIdPattern = /^UC[A-Za-z0-9_-]{22}$/;
export const videoIdPattern = /^[A-Za-z0-9_-]{11}$/;
const timingLabels = ["chorus", "verse", "bridge", "solo", "inst", "start"];

export type Timing = {
	analyzer: string;
	startMs: number;
	endMs: number;
	durationMs: number;
	label: string;
};

export function readTiming(value: unknown): Timing | undefined {
	if (!value || typeof value !== "object") return;
	const { analyzer, durationMs, startMs, endMs, label } = value as Timing;
	if (
		analyzer !== WRAPPED_ANALYZER ||
		!timingLabels.includes(label) ||
		!Number.isInteger(durationMs) ||
		!Number.isInteger(startMs) ||
		!Number.isInteger(endMs) ||
		durationMs < 1_000 ||
		durationMs > 480_000 ||
		startMs < 0 ||
		endMs > durationMs ||
		(label === "start"
			? startMs !== 0 || endMs !== durationMs
			: endMs - startMs < 8_000)
	)
		return;
	return { analyzer, durationMs, startMs, endMs, label };
}

export type CatalogArtistSnapshot = {
	youtubeId: string;
	name: string;
	artistMbid?: string;
	nameLanguage?: string;
	nameType?: CatalogArtistNameType;
	alternativeNameEntries?: CatalogArtistNameEntry[];
	alternativeNames: string[];
	musicbrainzAliases?: CatalogMusicBrainzAlias[];
};

export type CatalogChannelCheck = {
	artistMbid: string;
	channel?: CatalogArtistSnapshot;
};

export type CatalogVideoSnapshot = {
	videoId: string;
	baseVerifiedAt: string | null;
	metadata: {
		title: string;
		upload: boolean | null;
		metadataVersion: number;
		titleMetadata: SongTitleMetadata;
		titleLanguage?: string;
		titleType?: CatalogTitleType;
		alternativeTitleEntries?: CatalogTitleEntry[];
		alternativeTitles: string[];
		credits: Credit[];
		recordingChecked: true;
		recordingStatus: "matched" | "ambiguous" | "no_match";
		recordingMbid?: string;
		recordingSource?: "metadata" | "youtube_url";
		recordingCandidates?: string[];
		recordingAliases?: {
			recordingMbid: string;
			aliases: CatalogMusicBrainzAlias[];
		};
		artistAliases?: {
			artistMbid: string;
			aliases: CatalogMusicBrainzAlias[];
		}[];
	};
	artists: CatalogArtistSnapshot[];
	channelChecks: CatalogChannelCheck[];
};

function record(value: unknown): Record<string, unknown> | undefined {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function text(value: unknown) {
	if (typeof value !== "string") return;
	const trimmed = value.trim();
	if (trimmed && Array.from(trimmed).length <= 512) return trimmed;
}

function aliases(value: unknown, name: string) {
	if (
		!Array.isArray(value) ||
		value.length > MAX_CATALOG_ALIASES ||
		value.some(
			(entry) =>
				typeof entry !== "string" ||
				Array.from(entry.trim()).length > MAX_CATALOG_ALIAS_LENGTH,
		)
	)
		return;
	return catalogAliases(value, name);
}

export function readCatalogArtistSnapshot(
	value: unknown,
): CatalogArtistSnapshot | undefined {
	const row = record(value);
	if (
		!row ||
		typeof row.youtubeId !== "string" ||
		!channelIdPattern.test(row.youtubeId)
	)
		return;
	const name = text(row.name);
	const artistMbid = mbid(row.artistMbid);
	const nameLanguage = normalizeCatalogLanguage(row.nameLanguage);
	const nameType = readCatalogArtistNameType(row.nameType);
	const entries = readCatalogNameEntries(row.alternativeNameEntries, "artist");
	const alternativeNames = name && aliases(row.alternativeNames, name);
	const musicbrainzAliases = readMusicBrainzAliases(
		row.musicbrainzAliases,
		"artist",
	);
	if (
		!name ||
		!alternativeNames ||
		(row.nameLanguage !== undefined && !nameLanguage) ||
		(row.nameType !== undefined && !nameType) ||
		(row.alternativeNameEntries !== undefined && !entries) ||
		(row.artistMbid !== undefined && !artistMbid) ||
		(row.musicbrainzAliases !== undefined &&
			(!artistMbid || !musicbrainzAliases))
	)
		return;
	return {
		youtubeId: row.youtubeId,
		nameLanguage,
		nameType,
		alternativeNameEntries:
			entries && normalizeCatalogNameEntries(entries, name),
		name,
		artistMbid,
		alternativeNames,
		musicbrainzAliases,
	};
}

function readCredit(value: unknown): Credit | undefined {
	const row = record(value);
	if (!row) return;
	const name = text(row.name);
	const role = readSongArtistRole(row.role);
	const artistMbid = mbid(row.artistMbid);
	const channelId =
		typeof row.channelId === "string" && channelIdPattern.test(row.channelId)
			? row.channelId
			: undefined;
	if (
		!name ||
		!role ||
		(row.artistMbid !== undefined && !artistMbid) ||
		(row.channelId !== undefined && !channelId)
	)
		return;
	return { name, role, artistMbid, channelId };
}

export function readCatalogVideoSnapshot(
	value: unknown,
): CatalogVideoSnapshot | undefined {
	const row = record(value);
	if (
		!row ||
		typeof row.videoId !== "string" ||
		!videoIdPattern.test(row.videoId) ||
		(row.baseVerifiedAt !== null &&
			(typeof row.baseVerifiedAt !== "string" ||
				row.baseVerifiedAt.length > 40 ||
				!Number.isFinite(Date.parse(row.baseVerifiedAt))))
	)
		return;
	const metadata = record(row.metadata);
	if (
		!metadata ||
		!Array.isArray(metadata.credits) ||
		!metadata.credits.length ||
		metadata.credits.length > 32 ||
		(metadata.upload !== null && typeof metadata.upload !== "boolean") ||
		metadata.metadataVersion !== CATALOG_METADATA_VERSION ||
		metadata.recordingChecked !== true
	)
		return;
	const title = text(metadata.title);
	const titleLanguage = normalizeCatalogLanguage(metadata.titleLanguage);
	const titleType = readCatalogTitleType(metadata.titleType);
	const entries = readCatalogNameEntries(
		metadata.alternativeTitleEntries,
		"title",
	);
	const alternativeTitles = title && aliases(metadata.alternativeTitles, title);
	const titleMetadata = readSongTitleMetadata(metadata.titleMetadata);
	const credits = metadata.credits.map(readCredit);
	if (
		!title ||
		!alternativeTitles ||
		(metadata.titleLanguage !== undefined && !titleLanguage) ||
		(metadata.titleType !== undefined && !titleType) ||
		(metadata.alternativeTitleEntries !== undefined && !entries) ||
		!titleMetadata ||
		titleMetadata.recordingMatchVersion !== CATALOG_RECORDING_MATCH_VERSION ||
		titleMetadata.recordingCreditVersion !== CATALOG_RECORDING_CREDIT_VERSION ||
		JSON.stringify(titleMetadata).length > 24_576 ||
		credits.some((credit) => !credit)
	)
		return;
	const { recordingStatus, recordingSource } = metadata;
	const recordingMbid = mbid(metadata.recordingMbid);
	const candidates =
		Array.isArray(metadata.recordingCandidates) &&
		metadata.recordingCandidates.map(mbid);
	if (
		recordingStatus !== "matched" &&
		recordingStatus !== "ambiguous" &&
		recordingStatus !== "no_match"
	)
		return;
	if (
		(recordingStatus === "matched") !== !!recordingMbid ||
		(recordingStatus === "no_match"
			? recordingSource !== undefined
			: recordingSource !== "metadata" && recordingSource !== "youtube_url") ||
		(recordingStatus === "ambiguous"
			? !candidates ||
				candidates.length < 2 ||
				candidates.length > 20 ||
				candidates.some((id) => !id)
			: metadata.recordingCandidates !== undefined)
	)
		return;
	if (
		!Array.isArray(row.artists) ||
		row.artists.length > 32 ||
		!Array.isArray(row.channelChecks) ||
		row.channelChecks.length > 32
	)
		return;
	const creditList = credits as Credit[];
	const byChannel = new Map(
		creditList
			.filter(({ channelId }) => channelId)
			.map((credit) => [credit.channelId, credit]),
	);
	const artistIds = new Set(creditList.map(({ artistMbid }) => artistMbid));
	let recordingAliases: CatalogVideoSnapshot["metadata"]["recordingAliases"];
	if (metadata.recordingAliases !== undefined) {
		const snapshot = record(metadata.recordingAliases);
		const id = mbid(snapshot?.recordingMbid);
		const names = readMusicBrainzAliases(snapshot?.aliases, "recording");
		if (!id || !names || (recordingMbid && id !== recordingMbid)) return;
		recordingAliases = { recordingMbid: id, aliases: names };
	}
	let artistAliases: CatalogVideoSnapshot["metadata"]["artistAliases"];
	if (metadata.artistAliases !== undefined) {
		if (
			!Array.isArray(metadata.artistAliases) ||
			metadata.artistAliases.length > 32
		)
			return;
		artistAliases = [];
		const seen = new Set<string>();
		for (const value of metadata.artistAliases) {
			const snapshot = record(value);
			const id = mbid(snapshot?.artistMbid);
			const names = readMusicBrainzAliases(snapshot?.aliases, "artist");
			if (!id || !artistIds.has(id) || !names || seen.has(id)) return;
			artistAliases.push({ artistMbid: id, aliases: names });
			seen.add(id);
		}
	}
	const artists: CatalogArtistSnapshot[] = [];
	for (const value of row.artists) {
		const artist = readCatalogArtistSnapshot(value);
		if (
			!artist ||
			!byChannel.has(artist.youtubeId) ||
			(artist.artistMbid &&
				byChannel.get(artist.youtubeId)?.artistMbid !== artist.artistMbid)
		)
			return;
		artists.push(artist);
	}
	const channelChecks: CatalogChannelCheck[] = [];
	for (const value of row.channelChecks) {
		const check = record(value);
		const artistMbid = mbid(check?.artistMbid);
		if (!artistMbid || !artistIds.has(artistMbid)) return;
		const channel = readCatalogArtistSnapshot(check?.channel);
		if (
			check?.channel !== undefined &&
			(!channel || channel.artistMbid !== artistMbid)
		)
			return;
		channelChecks.push({ artistMbid, channel });
	}
	return {
		videoId: row.videoId,
		baseVerifiedAt: row.baseVerifiedAt,
		metadata: {
			title,
			titleLanguage,
			titleType,
			alternativeTitleEntries:
				entries && normalizeCatalogNameEntries(entries, title),
			alternativeTitles,
			titleMetadata,
			credits: creditList,
			upload: metadata.upload,
			metadataVersion: CATALOG_METADATA_VERSION,
			recordingChecked: true,
			recordingStatus,
			recordingMbid,
			recordingSource:
				recordingSource as CatalogVideoSnapshot["metadata"]["recordingSource"],
			recordingCandidates: candidates ? (candidates as string[]) : undefined,
			recordingAliases,
			artistAliases,
		},
		artists,
		channelChecks,
	};
}
