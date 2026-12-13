import { applySongDescription } from "../utils/description.ts";
import {
	artistNameVariants,
	creditedVideoArtist,
	formatArtistName,
	formatTitleParts,
} from "../utils/title.ts";
import { findYouTubeLink } from "../youtube/entity-links.ts";
import {
	expandReleaseArtistCredit,
	readYouTubeReleaseCredit,
} from "../youtube/release-credits.ts";
import {
	type CatalogMusicBrainzAlias,
	type CatalogTitleEntry,
	type CatalogTitleType,
	catalogEntryValues,
	collectMusicBrainzAliases,
	inferLanguageFromScript,
	inferredCatalogNameType,
	mergeCatalogNameEntries,
	musicBrainzAliasesToNameEntries,
	normalizeCatalogLanguage,
	withoutYouTubeTopicAliases,
	youtubeArtistName,
} from "./catalog-aliases.ts";
import {
	affiliatedArtistCredit,
	CATALOG_METADATA_VERSION,
} from "./catalog-policy.ts";
import { channelIdPattern } from "./catalog-submission.ts";
import {
	type MusicBrainzGet,
	type MusicBrainzUrlLookup,
	mbid,
	musicBrainzSearchValue,
	recordingSearchQuery,
	urlRelationshipIds,
	youtubeRecordingLookupParams,
} from "./musicbrainz.ts";
import {
	catalogIdentityKey,
	type MusicBrainzRecording,
	matchingRecordings,
	matchRecordingArtists,
	recordingMatchesMetadata,
	recordingVersion,
} from "./recording-match.ts";
import type { Song } from "./song.ts";
import type { SongArtistRole } from "./song-artist-role.ts";
import {
	deriveSongTitleMetadata,
	type SongTitleMetadata,
} from "./song-title-metadata.ts";

export type SourceDetails = {
	id: string;
	status?: { privacyStatus?: string };
	snippet?: {
		title?: string;
		description?: string;
		channelId?: string;
		channelTitle?: string;
		customUrl?: string;
		defaultLanguage?: string;
	};
	contentDetails?: { duration?: string };
	localizations?: Record<string, { title?: string }>;
};
export type YouTubeSourceFilter = "id" | "forHandle" | "forUsername";

export type Credit = {
	name: string;
	channelId?: string;
	artistMbid?: string;
	role?: SongArtistRole;
};
export type SourceSong = {
	title: string;
	searchTitle: string;
	sourceTitle: string;
	credits: Credit[];
	durationMs: number;
	upload: boolean | null;
	contributorRoles?: ReadonlyMap<string, ReadonlySet<string>>;
};

const contributorTypes: Record<string, string> = {
	arranger: "arranger",
	composer: "composer",
	lyricist: "lyricist",
	lyrics: "lyricist",
	producer: "producer",
	vocalist: "vocal",
	vocals: "vocal",
	ボーカル: "vocal",
	作曲: "composer",
	作詞: "lyricist",
	編曲: "arranger",
	プロデューサー: "producer",
};

function readContributorRoles(description: string) {
	const credits = new Map<string, Set<string>>();
	for (const [, labels, artist] of description.matchAll(
		/^([^:：\r\n]{1,160})[ \t]*[:：][ \t]*([^\r\n]{1,160})$/gm,
	)) {
		const name = catalogIdentityKey(artist);
		const roles = credits.get(name) ?? new Set<string>();
		for (const label of labels.split(/\s*,\s*|\s{2,}/)) {
			const role = contributorTypes[label.trim().toLowerCase()];
			if (typeof role === "string") roles.add(role);
		}
		if (name && roles.size) credits.set(name, roles);
	}
	return credits;
}

function videoDurationMs(duration?: string): number {
	const parts = duration?.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
	return parts
		? (Number(parts[1] ?? 0) * 3600 +
				Number(parts[2] ?? 0) * 60 +
				Number(parts[3] ?? 0)) *
				1000
		: 0;
}

export function catalogArtistName(name: string | undefined): string {
	return formatArtistName(youtubeArtistName(name ?? "")).slice(0, 512);
}

function localizedTitles(source: SourceDetails) {
	return Object.entries(source.localizations ?? {}).flatMap(
		([locale, { title }]) =>
			typeof title === "string"
				? [{ title, language: normalizeCatalogLanguage(locale) }]
				: [],
	);
}

function sourceLanguage(
	source: SourceDetails,
	primary: string,
	aliases: readonly CatalogMusicBrainzAlias[],
) {
	const key = (value: string) => value.trim().normalize("NFC").toLowerCase();
	const matches = aliases.filter(
		(alias) =>
			alias.type !== "Search hint" &&
			alias.locale &&
			key(alias.name) === key(primary),
	);
	return (
		normalizeCatalogLanguage(source.snippet?.defaultLanguage) ??
		localizedTitles(source).find(
			({ title, language }) => language && key(title) === key(primary),
		)?.language ??
		normalizeCatalogLanguage(
			(matches.find((alias) => alias.primary) ?? matches[0])?.locale,
		) ??
		inferLanguageFromScript(primary)
	);
}

function sourceEntry(
	primary: string,
	value: string,
	locale?: string,
): CatalogTitleEntry {
	const type = inferredCatalogNameType(primary, value, locale);
	return {
		value,
		type: type === "alias" && locale ? "translation" : type,
		language: locale ?? inferLanguageFromScript(value),
	};
}

function primaryNameType(
	entries: readonly { type: string }[],
	language?: string,
): CatalogTitleType {
	if (language?.split("-").includes("Latn")) return "romanization";
	return entries.some((entry) => entry.type === "original")
		? "translation"
		: "original";
}

export function sourceArtistNameEntries(
	source: SourceDetails,
	name: string,
	mbDetails?: { name?: string; aliases?: unknown[] },
	mbAliases: readonly CatalogMusicBrainzAlias[] = collectMusicBrainzAliases(
		mbDetails?.aliases ?? [],
		"artist",
	),
) {
	const title = source.snippet?.title ?? "";
	const localized = localizedTitles(source);
	const allowed = new Set(
		withoutYouTubeTopicAliases(
			localized.map((item) => item.title),
			title,
		),
	);
	const variants = artistNameVariants(youtubeArtistName(title)).map((value) =>
		sourceEntry(name, value),
	);
	const translations = localized
		.filter((item) => allowed.has(item.title))
		.flatMap(({ title, language }) =>
			artistNameVariants(title).map((value) =>
				sourceEntry(name, value, language),
			),
		);
	const entries = mergeCatalogNameEntries(
		[
			variants,
			translations,
			mbDetails?.name ? [sourceEntry(name, mbDetails.name)] : [],
			musicBrainzAliasesToNameEntries(mbAliases, "artist", name),
		],
		[],
		name,
	);
	const nameLanguage = sourceLanguage(source, name, mbAliases);
	return {
		nameLanguage,
		nameType: primaryNameType(entries, nameLanguage),
		entries,
	};
}

export function sourceArtistAliases(source: SourceDetails, name: string) {
	return catalogEntryValues(
		sourceArtistNameEntries(source, name).entries,
		name,
	);
}

export function sourceSongTitleEntries(
	source: SourceDetails,
	song: SourceSong & { titleMetadata: SongTitleMetadata },
	recording?: MusicBrainzRecording,
) {
	const { original, translation } = song.titleMetadata.titles;
	const aliases = collectMusicBrainzAliases(
		recording?.aliases ?? [],
		"recording",
	);
	const titleLanguage = sourceLanguage(source, original, aliases);
	const dual = original !== translation;
	const parsed: CatalogTitleEntry[] = dual
		? [
				{
					value: original,
					type: "original",
					language: titleLanguage,
				},
				{ value: translation, type: "translation" },
			]
		: [];
	const localizations = localizedTitles(source)
		.filter(({ title }) => title.trim() !== song.sourceTitle)
		.flatMap(({ title, language }): CatalogTitleEntry[] => {
			const part = (mode: "original" | "translation") =>
				formatTitleParts(
					title,
					mode,
					true,
					song.credits[0]?.name,
					song.upload !== false,
				).main;
			const left = part("original");
			const right = part("translation");
			if (left === right) return [sourceEntry(original, left, language)];
			return [
				{
					value: left,
					type: "original",
					language: inferLanguageFromScript(left),
				},
				sourceEntry(left, right, language),
			];
		});
	const entries = mergeCatalogNameEntries(
		[
			parsed,
			localizations,
			recording?.title ? [sourceEntry(original, recording.title)] : [],
			musicBrainzAliasesToNameEntries(aliases, "title", song.title),
		],
		[],
		song.title,
	);
	return {
		titleLanguage,
		titleType: dual ? undefined : primaryNameType(entries, titleLanguage),
		entries,
	};
}

export function sourceSongAliases(
	source: SourceDetails,
	song: SourceSong & { titleMetadata: SongTitleMetadata },
	recording?: MusicBrainzRecording,
) {
	return catalogEntryValues(
		sourceSongTitleEntries(source, song, recording).entries,
		song.title,
	);
}

export function readSourceSong(
	source: SourceDetails,
): (SourceSong & { titleMetadata: SongTitleMetadata }) | undefined {
	const snippet = source.snippet;
	const sourceTitle = snippet?.title?.trim();
	if (!snippet || !sourceTitle) return;
	const author = catalogArtistName(snippet.channelTitle);
	const artistId = channelIdPattern.test(snippet.channelId ?? "")
		? snippet.channelId
		: undefined;
	const description = snippet.description ?? "";
	const releaseCredit = readYouTubeReleaseCredit(sourceTitle, description);
	const releaseTrack = !!releaseCredit;
	const releasedArtists =
		releaseCredit?.artists.flatMap(expandReleaseArtistCredit) ?? [];
	const song: Song = {
		id: source.id,
		title: releaseCredit?.title ?? sourceTitle,
		artist: releasedArtists.join(", ") || author,
		artistId,
		artists: releasedArtists.map((name) => ({
			name,
			id:
				catalogIdentityKey(catalogArtistName(name)) ===
				catalogIdentityKey(author)
					? artistId
					: undefined,
		})),
		thumbnail: "",
	};
	const described = applySongDescription(song, description);
	const durationMs = videoDurationMs(source.contentDetails?.duration);
	const titleMetadata = deriveSongTitleMetadata(
		sourceTitle,
		described.title,
		described.artist,
		!releaseTrack,
		durationMs,
		description,
	);
	const names = new Map<string, Credit>();
	const titleCredit = creditedVideoArtist(song);
	const primary = described.artists?.length
		? described.artists
		: titleCredit
			? [titleCredit]
			: titleMetadata.coverArtists.length
				? titleMetadata.coverArtists.map((name) => ({
						name,
						id:
							catalogIdentityKey(catalogArtistName(name)) ===
							catalogIdentityKey(author)
								? artistId
								: undefined,
					}))
				: described.artist
					? [{ name: described.artist, id: described.artistId }]
					: [];
	for (const credit of [
		...primary,
		...titleMetadata.coverArtists.map((name) => ({ name, id: undefined })),
		...titleMetadata.featuredArtists.map((name) => ({ name, id: undefined })),
	]) {
		const name = catalogArtistName(credit.name);
		const key = catalogIdentityKey(name);
		const existing = names.get(key);
		if (!key || existing?.channelId) continue;
		const linked = described.creditIds?.find(
			(item) => catalogIdentityKey(catalogArtistName(item.name)) === key,
		)?.id;
		const candidateId = credit.id ?? linked;
		const channelId = channelIdPattern.test(candidateId ?? "")
			? candidateId
			: undefined;
		if (!existing || channelId)
			names.set(key, {
				name: existing?.name ?? name,
				channelId,
			});
	}
	const featureKeys = new Set(
		titleMetadata.featuredArtists.map((name) =>
			catalogIdentityKey(catalogArtistName(name)),
		),
	);
	return {
		title: titleMetadata.titles.both,
		searchTitle: titleMetadata.titles.original,
		sourceTitle,
		credits: [...names.values()].slice(0, 32).map(
			(credit, index): Credit => ({
				...credit,
				role: featureKeys.has(catalogIdentityKey(credit.name))
					? "featured"
					: index === 0
						? "primary"
						: "additional",
			}),
		),
		durationMs,
		upload: releaseTrack ? false : null,
		contributorRoles: releaseTrack
			? readContributorRoles(description)
			: undefined,
		titleMetadata,
	};
}

type RecordingSource = "youtube_url" | "metadata";
type RecordingResolution =
	| { status: "no_match" }
	| { status: "ambiguous"; source: RecordingSource; candidates: string[] }
	| {
			status: "matched";
			source: RecordingSource;
			recording: MusicBrainzRecording;
	  };
type MusicBrainzArtist = {
	id?: string;
	name?: string;
	"sort-name"?: string;
	aliases?: { name?: string; type?: string | null }[];
	relations?: {
		type?: string;
		direction?: string;
		ended?: boolean;
		artist?: { name?: string; "sort-name"?: string };
		url?: { resource?: string };
	}[];
};

function musicBrainzArtistNames(artist: MusicBrainzArtist) {
	return [
		artist.name,
		...(artist.aliases ?? [])
			.filter(({ type }) => type === "Artist name")
			.map(({ name }) => name),
	].filter((name): name is string => !!name);
}

function isBandMember(artist: MusicBrainzArtist, band: string) {
	const key = catalogIdentityKey(band);
	return artist.relations?.some(
		(relation) =>
			relation.type === "member of band" &&
			relation.direction === "forward" &&
			!relation.ended &&
			[relation.artist?.name, relation.artist?.["sort-name"]].some(
				(name) => !!name && catalogIdentityKey(name) === key,
			),
	);
}

async function withAffiliatedRecordingCredits(
	get: MusicBrainzGet,
	recording: MusicBrainzRecording,
	names: string[],
	memberships = new Map<string, MusicBrainzArtist>(),
) {
	const { matches } = matchRecordingArtists(recording, names);
	const aliases = new Map<string, string[]>();
	for (const [index, name] of names.entries()) {
		if (matches[index]) continue;
		const credit = affiliatedArtistCredit(name);
		if (!credit) continue;
		const artistId = matchRecordingArtists(recording, [credit.artist])
			.matches[0]?.id;
		if (!artistId) continue;
		let artist = memberships.get(artistId);
		if (!artist) {
			artist = await get<MusicBrainzArtist>(`artist/${artistId}`, {
				inc: "artist-rels",
			});
			if (!artist || mbid(artist.id) !== artistId)
				throw new Error("MusicBrainz returned a different artist");
			memberships.set(artistId, artist);
		}
		if (isBandMember(artist, credit.group))
			aliases.set(artistId, [...(aliases.get(artistId) ?? []), name]);
	}
	if (!aliases.size) return recording;
	return {
		...recording,
		"artist-credit": recording["artist-credit"]?.map((credit) => {
			const artist = credit.artist;
			const id = mbid(artist?.id);
			const names = id && aliases.get(id);
			return artist && names
				? {
						...credit,
						artist: {
							...artist,
							aliases: [
								...(artist.aliases ?? []),
								...names.map((name) => ({ name, type: "Artist name" })),
							],
						},
					}
				: credit;
		}),
	};
}

const recordingArtistIncludes =
	"artist-credits+aliases+artist-rels+work-rels+work-level-rels";

export async function readPublicRecording(
	get: MusicBrainzGet,
	id: string,
	names: string[] = [],
) {
	const recording = await get<MusicBrainzRecording>(`recording/${id}`, {
		inc: recordingArtistIncludes,
	});
	if (!recording || mbid(recording.id) !== id)
		throw new Error("MusicBrainz returned an invalid recording");
	return withAffiliatedRecordingCredits(get, recording, names);
}

async function recordingsWithVideoLink(
	get: MusicBrainzGet,
	candidates: MusicBrainzRecording[],
	videoId: string,
	durationMs: number,
) {
	const nearby = candidates
		.filter(({ length }) => length && Math.abs(length - durationMs) <= 7_000)
		.map(({ id }) => id);
	const matches: MusicBrainzRecording[] = [];
	for (const id of [...new Set(nearby)].slice(0, 3)) {
		const recording = await readRecordingLinkedToVideo(get, id, videoId);
		if (recording) matches.push(recording);
	}
	return matches;
}

export async function readRecordingLinkedToVideo(
	get: MusicBrainzGet,
	id: string,
	videoId: string,
	names: string[] = [],
) {
	const recording = await get<MusicBrainzRecording>(
		`recording/${id}`,
		{ inc: `${recordingArtistIncludes}+url-rels` },
		true,
	);
	if (!recording || mbid(recording.id) !== id) return;
	const linked = recording.relations?.some(({ ended, url }) => {
		const link = !ended && url?.resource && findYouTubeLink(url.resource);
		return link && link.kind === "video" && link.id === videoId;
	});
	if (linked) return withAffiliatedRecordingCredits(get, recording, names);
}

export async function readRecordingMetadataHint(
	get: MusicBrainzGet,
	id: string,
	song: SourceSong,
) {
	if (song.upload !== false) return;
	const candidate = await get<MusicBrainzRecording>(
		`recording/${id}`,
		{ inc: recordingArtistIncludes },
		true,
	);
	if (
		!candidate?.length ||
		mbid(candidate.id) !== id ||
		Math.abs(candidate.length - song.durationMs) > 2_000
	)
		return;
	return matchingRecordings(
		[candidate],
		song.searchTitle,
		song.sourceTitle,
		song.durationMs,
		song.credits.map(({ name }) => name),
	)[0];
}

type ReleaseUpload = {
	source: SourceDetails;
	getVideo: (id: string) => Promise<SourceDetails | null>;
};

function releasePage(description: string) {
	const pages = new Map<string, string>();
	for (const [, host, slug] of description.matchAll(
		/^[ \t]*https:\/\/(bfan\.link|ffm\.to|(?:[\w-]+\.)?lnk\.to)\/([\w-]{3,100})\/?(?:[?#][^\s]*)?[ \t]*$/gim,
	)) {
		const title = slug.replace(/[-_]+/g, " ").trim();
		if (title) pages.set(`https://${host.toLowerCase()}/${slug}`, title);
	}
	if (pages.size === 1) return pages.entries().next().value;
}

async function findReleaseUploadRecording(
	get: MusicBrainzGet,
	{ source, getVideo }: ReleaseUpload,
	song: SourceSong,
): Promise<RecordingResolution> {
	const description = source.snippet?.description ?? "";
	const page = releasePage(description);
	const credits = readContributorRoles(description);
	if (!page || !credits.size || !song.durationMs) return { status: "no_match" };
	const [releaseUrl, title] = page;
	const duration = `[${Math.max(1, song.durationMs - 1_000)} TO ${song.durationMs + 1_000}]`;
	const result = await get<{ recordings?: MusicBrainzRecording[] }>(
		"recording",
		{
			query: `+recording:${musicBrainzSearchValue(title)} +dur:${duration}`,
			limit: "10",
		},
	);
	if (!Array.isArray(result?.recordings))
		throw new Error("MusicBrainz returned an invalid release recording search");
	const matchesMetadata = (candidate: MusicBrainzRecording) =>
		!!candidate.length &&
		Math.abs(candidate.length - song.durationMs) <= 1_000 &&
		recordingMatchesMetadata(
			candidate,
			title,
			song.sourceTitle,
			song.durationMs,
		);
	const candidates = new Set(
		result.recordings.flatMap((candidate) =>
			matchesMetadata(candidate) ? (mbid(candidate.id) ?? []) : [],
		),
	);
	if (candidates.size > 3) return { status: "no_match" };
	const matches: MusicBrainzRecording[] = [];
	for (const id of candidates) {
		const candidate = await get<MusicBrainzRecording>(
			`recording/${id}`,
			{
				inc: `${recordingArtistIncludes}+url-rels`,
			},
			true,
		);
		if (!candidate || mbid(candidate.id) !== id || !matchesMetadata(candidate))
			continue;
		const ids = new Set(
			candidate.relations?.flatMap(({ ended, url }) => {
				const link = !ended && url?.resource && findYouTubeLink(url.resource);
				return link && link.kind === "video" ? [link.id] : [];
			}),
		);
		for (const linkedId of [...ids].slice(0, 3)) {
			const linked = linkedId === source.id ? source : await getVideo(linkedId);
			const linkedDuration = videoDurationMs(linked?.contentDetails?.duration);
			if (
				linked?.id !== linkedId ||
				linked.status?.privacyStatus !== "public" ||
				!linkedDuration ||
				Math.abs(linkedDuration - song.durationMs) > 1_000
			)
				continue;
			const otherDescription = linked.snippet?.description ?? "";
			if (releasePage(otherDescription)?.[0] !== releaseUrl) continue;
			const otherCredits = readContributorRoles(otherDescription);
			if (
				credits.size !== otherCredits.size ||
				![...credits].every(([name, roles]) => {
					const other = otherCredits.get(name);
					return (
						other?.size === roles.size &&
						[...roles].every((role) => other.has(role))
					);
				})
			)
				continue;
			matches.push(candidate);
			break;
		}
	}
	if (matches.length > 1)
		return {
			status: "ambiguous",
			source: "metadata",
			candidates: matches.map(({ id }) => id),
		};
	if (matches.length === 1)
		return { status: "matched", source: "metadata", recording: matches[0] };
	return { status: "no_match" };
}

export async function findPublicRecording(
	get: MusicBrainzGet,
	videoId: string,
	song: SourceSong,
	recordingHint?: string,
	linkedIds?: readonly string[],
	releaseUpload?: ReleaseUpload,
): Promise<RecordingResolution> {
	let linkError: unknown;
	const names = song.credits.map(({ name }) => name);
	let ids = linkedIds ?? [];
	for (const music of linkedIds
		? []
		: song.upload === false
			? [true, false]
			: [false, true]) {
		const linked = await get<MusicBrainzUrlLookup>(
			"url",
			youtubeRecordingLookupParams(videoId, music),
			true,
		).catch((error: unknown) => {
			linkError = error;
			return undefined;
		});
		ids = urlRelationshipIds(linked, "recording");
		if (ids.length) break;
	}
	if (ids.length > 1)
		return {
			status: "ambiguous",
			source: "youtube_url",
			candidates: ids.slice(0, 20),
		};
	if (ids.length === 1) {
		const recording = await readPublicRecording(get, ids[0], names);
		return { status: "matched", source: "youtube_url", recording };
	}
	if (!song.credits.length || !song.durationMs) {
		if (linkError) throw linkError;
		return { status: "no_match" };
	}
	if (song.upload !== false && releaseUpload) {
		const companion = await findReleaseUploadRecording(
			get,
			releaseUpload,
			song,
		);
		if (companion.status !== "no_match") return companion;
	}
	// Artist names help rank search results, but MusicBrainz's recording index
	// can omit localized artist aliases. Validate identities from returned credits.
	const result = await get<{ recordings?: MusicBrainzRecording[] }>(
		"recording",
		{
			query: recordingSearchQuery(
				song.searchTitle,
				song.durationMs,
				song.credits[0].name,
			),
			limit: "20",
		},
	);
	if (!Array.isArray(result?.recordings))
		throw new Error("MusicBrainz returned an invalid recording search");
	const candidates = result.recordings.filter(({ id }) => mbid(id));
	// The client search can surface a recording the catalog query missed. Load
	// it from MusicBrainz and check it alongside the catalog's own candidates.
	if (
		recordingHint &&
		!candidates.some(({ id }) => mbid(id) === recordingHint)
	) {
		const hinted = await get<MusicBrainzRecording>(
			`recording/${recordingHint}`,
			{ inc: recordingArtistIncludes },
			true,
		);
		if (hinted && mbid(hinted.id) === recordingHint) candidates.push(hinted);
	}
	const findMatches = (recordings: MusicBrainzRecording[], credits = names) =>
		matchingRecordings(
			recordings,
			song.searchTitle,
			song.sourceTitle,
			song.durationMs,
			credits,
		);
	let matches = findMatches(candidates);
	if (!matches.length && names.some(affiliatedArtistCredit)) {
		const memberships = new Map<string, MusicBrainzArtist>();
		const verified: MusicBrainzRecording[] = [];
		for (const candidate of candidates) {
			const exact = matchRecordingArtists(candidate, names).matches;
			const tentative = names.map((name, index) =>
				exact[index] ? name : (affiliatedArtistCredit(name)?.artist ?? name),
			);
			// Check memberships only for otherwise plausible recordings.
			if (findMatches([candidate], tentative).length)
				verified.push(
					await withAffiliatedRecordingCredits(
						get,
						candidate,
						names,
						memberships,
					),
				);
		}
		matches = findMatches(verified);
	}
	if (!matches.length && song.upload === false) {
		// The recording index omits performer relationships and can omit aliases.
		const nearby = [
			...new Set(
				candidates
					.filter((candidate) =>
						recordingMatchesMetadata(
							candidate,
							song.searchTitle,
							song.sourceTitle,
							song.durationMs,
						),
					)
					.map(({ id }) => id),
			),
		];
		if (nearby.length <= 3) {
			const details: MusicBrainzRecording[] = [];
			const memberships = new Map<string, MusicBrainzArtist>();
			for (const id of nearby) {
				const candidate = await get<MusicBrainzRecording>(
					`recording/${id}`,
					{ inc: recordingArtistIncludes },
					true,
				);
				if (candidate && mbid(candidate.id) === id)
					details.push(
						await withAffiliatedRecordingCredits(
							get,
							candidate,
							names,
							memberships,
						),
					);
			}
			matches = findMatches(details);
		}
	}
	let source: RecordingSource = "metadata";
	// Covers and remixes can carry version or work credits outside the title.
	// Confirm the exact upload from the recording when metadata alone is insufficient.
	if (
		!matches.length &&
		recordingVersion(song.sourceTitle)
			.split(",")
			.some((version) => version === "cover" || version === "remix")
	) {
		matches = await recordingsWithVideoLink(
			get,
			candidates,
			videoId,
			song.durationMs,
		);
		source = "youtube_url";
	}
	if (matches.length > 1)
		return {
			status: "ambiguous",
			source,
			candidates: matches.map(({ id }) => id),
		};
	if (matches.length)
		return { status: "matched", source, recording: matches[0] };
	if (linkError) throw linkError;
	return { status: "no_match" };
}

export function reconcileRecordingCredits(
	song: SourceSong & { titleMetadata: SongTitleMetadata },
	recording: MusicBrainzRecording,
	contributors?: ReadonlyMap<string, string>,
) {
	const { matches } = matchRecordingArtists(
		recording,
		song.credits.map(({ name }) => name),
	);
	return reconcileSongCredits({
		...song,
		credits: song.credits.map((credit, index) => ({
			...credit,
			artistMbid:
				matches[index]?.id ??
				contributors?.get(catalogIdentityKey(credit.name)) ??
				credit.artistMbid,
		})),
	});
}

/** Corroborate distributor production credits with this recording or its work. */
export async function resolveRecordingContributors(
	get: MusicBrainzGet,
	song: SourceSong,
	recording: MusicBrainzRecording,
) {
	const names = song.credits.map(({ name }) => name);
	const { matches } = matchRecordingArtists(recording, names);
	const unresolved = names.flatMap((name, index) => {
		const key = catalogIdentityKey(name);
		const roles = song.contributorRoles?.get(key);
		return roles && !matches[index]?.id && !song.credits[index].artistMbid
			? [{ key, roles }]
			: [];
	});
	const confirmed = new Map<string, string>();
	if (!unresolved.length) return confirmed;
	// Search responses can verify a recording without including its relationships.
	const details = recording.relations
		? recording
		: await readPublicRecording(get, recording.id, names);
	const relationships = (details.relations ?? []).filter(({ ended }) => !ended);
	const related = [
		...relationships,
		...relationships.flatMap(({ type, work }) =>
			type === "performance" ? (work?.relations ?? []) : [],
		),
	];
	const profiles = new Map<string, MusicBrainzArtist | undefined>();
	for (const { key, roles } of unresolved) {
		const candidates = new Map<string, MusicBrainzArtist>();
		for (const { type, artist, ended } of related) {
			const id = mbid(artist?.id);
			if (artist && id && type && roles.has(type) && !ended)
				candidates.set(id, artist);
		}
		if (candidates.size > 4) continue;
		const matching = new Set<string>();
		for (const [id, artist] of candidates) {
			const hasName = (profile: MusicBrainzArtist) =>
				[...musicBrainzArtistNames(profile), profile["sort-name"]].some(
					(name) => name && catalogIdentityKey(name) === key,
				);
			if (hasName(artist)) {
				matching.add(id);
				continue;
			}
			if (!profiles.has(id))
				profiles.set(
					id,
					await get<MusicBrainzArtist>(
						`artist/${id}`,
						{ inc: "aliases" },
						true,
					),
				);
			const profile = profiles.get(id);
			if (profile && mbid(profile.id) === id && hasName(profile))
				matching.add(id);
		}
		if (matching.size === 1) confirmed.set(key, [...matching][0]);
	}
	return confirmed;
}

export function reconcileSongCredits(
	song: SourceSong & { titleMetadata: SongTitleMetadata },
) {
	const groups = new Map<string | number, Credit[]>();
	for (const [index, credit] of song.credits.entries()) {
		const key = credit.artistMbid ?? index;
		const group = groups.get(key) ?? [];
		group.push(credit);
		groups.set(key, group);
	}

	const byName = new Map<string, Credit>();
	const credits = [...groups.values()].map((group) => {
		const preferred =
			group.find(({ role }) => role === "primary") ??
			group.find(({ role }) => role === "featured") ??
			group[0];
		const channels = new Set(
			group.flatMap(({ channelId }) => (channelId ? [channelId] : [])),
		);
		const credit = {
			...preferred,
			channelId:
				channels.size === 1 ? channels.values().next().value : undefined,
		};
		for (const { name } of group) byName.set(catalogIdentityKey(name), credit);
		return credit;
	});

	const reconcileNames = (names: string[], featuredOnly = false) => [
		...new Set(
			names.flatMap((name) => {
				const credit = byName.get(catalogIdentityKey(catalogArtistName(name)));
				if (featuredOnly && credit?.role === "primary") return [];
				return credit?.name ?? name;
			}),
		),
	];
	const { titleMetadata } = song;
	return {
		...song,
		credits,
		titleMetadata: {
			...titleMetadata,
			featuredArtists: reconcileNames(titleMetadata.featuredArtists, true),
			rawFeaturedArtists: reconcileNames(
				titleMetadata.rawFeaturedArtists,
				true,
			),
			coverArtists: reconcileNames(titleMetadata.coverArtists),
		},
	};
}

export function songCatalogMetadata(
	source: SourceDetails,
	song: SourceSong & { titleMetadata: SongTitleMetadata },
	recording?: MusicBrainzRecording,
) {
	const { titleLanguage, titleType, entries } = sourceSongTitleEntries(
		source,
		song,
		recording,
	);
	return {
		title: song.title,
		titleLanguage,
		titleType,
		alternativeTitleEntries: entries,
		upload: song.upload,
		metadataVersion: CATALOG_METADATA_VERSION,
		titleMetadata: song.titleMetadata,
		alternativeTitles: catalogEntryValues(entries, song.title),
		credits: song.credits,
		recordingChecked: false,
	};
}

export async function findPublicArtist(
	get: MusicBrainzGet,
	source: SourceDetails,
) {
	const urls = [
		`https://music.youtube.com/channel/${source.id}`,
		`https://www.youtube.com/channel/${source.id}`,
	];
	const handle = source.snippet?.customUrl;
	if (handle?.startsWith("@"))
		urls.push(
			`https://www.youtube.com/@${encodeURIComponent(handle.slice(1))}`,
		);
	const matches = new Set<string>();
	for (const resource of urls) {
		const linked = await get<MusicBrainzUrlLookup>(
			"url",
			{ resource, inc: "artist-rels" },
			true,
		);
		for (const id of urlRelationshipIds(linked, "artist")) matches.add(id);
	}
	return matches.size === 1 ? matches.values().next().value : undefined;
}

function youtubeChannelReference(
	resource: string,
): { filter: YouTubeSourceFilter; value: string; legacy?: true } | undefined {
	try {
		const url = new URL(resource);
		if (
			!["https:", "http:"].includes(url.protocol) ||
			![
				"youtube.com",
				"www.youtube.com",
				"music.youtube.com",
				"m.youtube.com",
			].includes(url.hostname)
		)
			return;
		const [kind, id] = url.pathname
			.split("/")
			.filter(Boolean)
			.map(decodeURIComponent);
		if (kind === "channel" && channelIdPattern.test(id ?? ""))
			return { filter: "id", value: id };
		if (kind?.startsWith("@") && /^@[^\s/?#]{1,100}$/u.test(kind))
			return { filter: "forHandle", value: kind };
		if (kind === "user" && /^[^\s/?#]{1,100}$/u.test(id ?? ""))
			return { filter: "forUsername", value: id };
		const custom =
			kind === "c"
				? id
				: url.pathname.split("/").filter(Boolean).length === 1
					? kind
					: undefined;
		if (
			custom &&
			/^[A-Za-z0-9_.-]{3,30}$/.test(custom) &&
			![
				"about",
				"browse",
				"feed",
				"featured",
				"live",
				"playlist",
				"results",
				"shorts",
				"videos",
				"watch",
			].includes(custom.toLowerCase())
		)
			return { filter: "forHandle", value: `@${custom}`, legacy: true };
	} catch {
		// A malformed URL relationship cannot identify a channel.
	}
}

export async function findMusicBrainzArtistChannel(
	get: MusicBrainzGet,
	id: string,
	fetchChannel: (
		value: string,
		filter: YouTubeSourceFilter,
	) => Promise<SourceDetails | undefined>,
	requireNameMatch = false,
	band?: string,
) {
	const artist = await get<MusicBrainzArtist>(
		`artist/${id}`,
		{ inc: band ? "url-rels+aliases+artist-rels" : "url-rels+aliases" },
		true,
	);
	if (!artist) return;
	if (mbid(artist.id) !== id)
		throw new Error("MusicBrainz returned a different artist");
	if (band && !isBandMember(artist, band)) return;
	const artistNames = musicBrainzArtistNames(artist);
	const artistKeys = new Set(
		[...artistNames, artist["sort-name"] ?? ""]
			.map(catalogIdentityKey)
			.filter(Boolean),
	);

	// Artist pages use YouTube Music. An artist can also have a separate video channel.
	for (const type of ["youtube music", "youtube"]) {
		const references = new Map<
			string,
			NonNullable<ReturnType<typeof youtubeChannelReference>>
		>();
		for (const relation of artist.relations ?? []) {
			if (relation.type !== type || relation.ended || !relation.url?.resource)
				continue;
			const reference = youtubeChannelReference(relation.url.resource);
			if (reference) {
				const key = `${reference.filter}:${reference.value}`;
				if (!reference.legacy || !references.has(key))
					references.set(key, reference);
			}
		}
		if (references.size > 4) return;
		const verified = new Map<string, SourceDetails>();
		let verifiedReferences = 0;
		const hasArtistName = (source: SourceDetails) =>
			[
				source.snippet?.title,
				...localizedTitles(source).map((item) => item.title),
			].some((name) =>
				artistKeys.has(catalogIdentityKey(catalogArtistName(name))),
			);
		for (const { source, legacy } of await Promise.all(
			[...references.values()].map(async ({ value, filter, legacy }) => ({
				source: await fetchChannel(value, filter),
				legacy,
			})),
		)) {
			if (
				source &&
				source.status?.privacyStatus === "public" &&
				channelIdPattern.test(source.id) &&
				(!legacy || hasArtistName(source))
			) {
				verifiedReferences++;
				verified.set(source.id, source);
			}
		}
		const candidates = [...verified.values()];
		const options =
			requireNameMatch ||
			candidates.length > 1 ||
			(references.size > 1 && verifiedReferences !== references.size)
				? candidates.filter(hasArtistName)
				: candidates;
		if (options.length > 1 || (candidates.length > 1 && !options.length))
			return;
		const channel = options[0];
		if (!channel) continue;
		const name = catalogArtistName(channel.snippet?.title);
		if (!name) return;
		const { nameType, nameLanguage, entries } = sourceArtistNameEntries(
			channel,
			name,
			artist,
		);
		return {
			youtubeId: channel.id,
			name,
			nameType,
			nameLanguage,
			alternativeNameEntries: entries,
			alternativeNames: catalogEntryValues(
				entries.filter((entry) => entry.type !== "legal"),
				name,
			),
		};
	}
}

async function findArtistIds(get: MusicBrainzGet, name: string) {
	const nameQuery = musicBrainzSearchValue(name);
	const result = await get<{ artists?: MusicBrainzArtist[] }>("artist", {
		query: `artist:${nameQuery} OR alias:${nameQuery}`,
		limit: "20",
	});
	if (!Array.isArray(result?.artists))
		throw new Error("MusicBrainz returned an invalid artist search");
	const key = catalogIdentityKey(name);
	const matches = new Set(
		result.artists.flatMap((artist) => {
			const id = mbid(artist.id);
			return id &&
				musicBrainzArtistNames(artist).some(
					(label) => catalogIdentityKey(label) === key,
				)
				? [id]
				: [];
		}),
	);
	return matches;
}

export async function findReleaseCreditChannel(
	get: MusicBrainzGet,
	name: string,
	fetchChannel: Parameters<typeof findMusicBrainzArtistChannel>[2],
) {
	let matches = await findArtistIds(get, name);
	const affiliation =
		matches.size === 0 ? affiliatedArtistCredit(name) : undefined;
	if (affiliation) matches = await findArtistIds(get, affiliation.artist);
	const artistMbid =
		matches.size === 1 ? matches.values().next().value : undefined;
	if (!artistMbid) return;
	const channel = await findMusicBrainzArtistChannel(
		get,
		artistMbid,
		fetchChannel,
		true,
		affiliation?.group,
	);
	return channel && { ...channel, artistMbid };
}
