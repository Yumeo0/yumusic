import { catalogAliases } from "../../../src/lib/music/catalog-aliases.ts";
import {
	affiliatedArtistCredit,
	WRAPPED_ANALYZER,
} from "../../../src/lib/music/catalog-policy.ts";
import { mbid } from "../../../src/lib/music/musicbrainz.ts";
import {
	catalogIdentityKey,
	type MusicBrainzRecording,
	matchingRecordings,
	matchRecordingArtists,
	recordingVersion,
} from "../../../src/lib/music/recording-match.ts";
import type { Song } from "../../../src/lib/music/song.ts";
import type { SongArtistRole } from "../../../src/lib/music/song-artist-role.ts";
import {
	deriveSongTitleMetadata,
	type SongTitleMetadata,
} from "../../../src/lib/music/song-title-metadata.ts";
import { applySongDescription } from "../../../src/lib/utils/description.ts";
import {
	artistNameVariants,
	creditedVideoArtist,
	formatArtistName,
	formatTitleParts,
	splitFeaturedTitle,
} from "../../../src/lib/utils/title.ts";
import { findYouTubeLink } from "../../../src/lib/youtube/entity-links.ts";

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

type SourceDetails = {
	id: string;
	status?: { privacyStatus?: string };
	snippet?: {
		title?: string;
		description?: string;
		channelId?: string;
		channelTitle?: string;
		customUrl?: string;
	};
	contentDetails?: { duration?: string };
	localizations?: Record<string, { title?: string }>;
};
type YouTubeSourceFilter = "id" | "forHandle" | "forUsername";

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

export async function fetchPublicSource(
	kind: "videos" | "channels",
	id: string,
	apiKey: string,
	filter: YouTubeSourceFilter = "id",
): Promise<SourceDetails | undefined> {
	const params = new URLSearchParams({
		[filter]: id,
		part:
			kind === "videos"
				? "snippet,status,contentDetails,localizations"
				: "snippet,status,localizations",
		key: apiKey,
	});
	const response = await fetch(
		`https://www.googleapis.com/youtube/v3/${kind}?${params}`,
		{
			signal: AbortSignal.timeout(4_000),
		},
	);
	if (!response.ok)
		throw new Error(`YouTube responded with ${response.status}`);
	const data = (await response.json()) as { items?: SourceDetails[] };
	if (!Array.isArray(data.items))
		throw new Error("YouTube returned an invalid source response");
	if (filter !== "id" && data.items.length > 1)
		throw new Error(
			"YouTube returned more than one channel for the identifier",
		);
	const source =
		filter === "id" ? data.items.find((item) => item.id === id) : data.items[0];
	if (
		!source ||
		["private", "unlisted"].includes(source.status?.privacyStatus ?? "")
	)
		return;
	if (source.status?.privacyStatus !== "public")
		throw new Error("YouTube returned no visibility status");
	return source;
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
	return formatArtistName(name?.replace(/\s+-\s+Topic$/i, "") ?? "").slice(
		0,
		512,
	);
}

function localizedTitles(source: SourceDetails) {
	return Object.values(source.localizations ?? {}).flatMap(({ title }) =>
		typeof title === "string" ? [title] : [],
	);
}

export function sourceArtistAliases(source: SourceDetails, name: string) {
	const title = source.snippet?.title ?? "";
	// Auto-generated Topic channels localize the channel label along with the artist.
	const localizations = /\s+-\s+Topic$/i.test(title)
		? []
		: localizedTitles(source);
	return catalogAliases(
		[title, ...localizations].flatMap((title) =>
			artistNameVariants(title.replace(/\s+-\s+Topic$/i, "")),
		),
		name,
	);
}

export function sourceSongAliases(
	source: SourceDetails,
	song: SourceSong & { titleMetadata: SongTitleMetadata },
	recording?: MusicBrainzRecording,
) {
	const { original, translation } = song.titleMetadata.titles;
	const localizations = localizedTitles(source)
		.filter((title) => title.trim() !== song.sourceTitle)
		.flatMap((title) =>
			(["original", "translation"] as const).map(
				(mode) =>
					formatTitleParts(
						title,
						mode,
						true,
						song.credits[0]?.name,
						song.upload !== false,
					).main,
			),
		);
	return catalogAliases(
		[
			original,
			translation,
			...localizations,
			recording?.title,
			...(recording?.aliases ?? []).map(({ name }) => name),
		],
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
	const releaseTrack =
		/^Provided to YouTube by /im.test(description) &&
		/^Auto-generated by YouTube\.?\s*$/im.test(description);
	const releaseCredits = releaseTrack
		? description
				.split(/\r?\n/)
				.map((line) => line.trim().split(" · "))
				.filter((fields) => fields.length > 1)
		: [];
	const sourceKey = catalogIdentityKey(sourceTitle);
	const [releaseTitle, ...releasedArtists] =
		releaseCredits.find(([title]) => catalogIdentityKey(title) === sourceKey) ??
		releaseCredits.find(([title]) => {
			const { main, feats } = splitFeaturedTitle(title);
			return feats.length > 0 && catalogIdentityKey(main) === sourceKey;
		}) ??
		[];
	const song: Song = {
		id: source.id,
		title: releaseTitle ?? sourceTitle,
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
		titleMetadata,
	};
}

type Relationship = { recording?: { id?: string }; artist?: { id?: string } };
type RecordingSource = "youtube_url" | "metadata";
type RecordingResolution =
	| { status: "no_match" }
	| { status: "ambiguous"; source: RecordingSource; candidates: string[] }
	| {
			status: "matched";
			source: RecordingSource;
			recording: MusicBrainzRecording;
	  };
type MusicBrainzGet = <T>(
	path: string,
	params: Record<string, string>,
	allowMissing?: boolean,
) => Promise<T | undefined>;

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

export function musicBrainzProvider(
	reserve: () => Promise<boolean>,
	userAgent: string,
): MusicBrainzGet {
	return async (path, params, allowMissing) => {
		const query = new URLSearchParams({ ...params, fmt: "json" });
		if (params.inc) query.set("inc", params.inc.replaceAll("+", " "));
		for (let attempt = 0; ; attempt++) {
			let reserved = false;
			for (let check = 0; check < 8 && !reserved; check++) {
				if (check) await new Promise((resolve) => setTimeout(resolve, 200));
				reserved = await reserve();
			}
			if (!reserved) throw new Error("MusicBrainz request budget is busy");
			const response = await fetch(
				`https://musicbrainz.org/ws/2/${path}?${query}`,
				{
					headers: { Accept: "application/json", "User-Agent": userAgent },
					signal: AbortSignal.timeout(3_500),
				},
			);
			if (allowMissing && response.status === 404) return;
			if (response.ok) return await response.json();
			const retry = response.headers.get("Retry-After");
			const delay = retry === null ? 1_500 : Number(retry) * 1_000;
			if (
				response.status !== 503 ||
				attempt ||
				!Number.isFinite(delay) ||
				delay > 2_500
			)
				throw new Error(`MusicBrainz responded with ${response.status}`);
			await response.body?.cancel();
			await new Promise((resolve) =>
				setTimeout(resolve, Math.max(delay, 1_100)),
			);
		}
	};
}

function relationshipIds(
	relations: Relationship[],
	kind: "recording" | "artist",
) {
	return [
		...new Set(relations.flatMap((relation) => mbid(relation[kind]?.id) ?? [])),
	];
}

function searchValue(value: string) {
	return `"${value.replace(/["\\]/g, "\\$&")}"`;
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

export async function readPublicRecording(
	get: MusicBrainzGet,
	id: string,
	names: string[] = [],
) {
	const recording = await get<MusicBrainzRecording>(`recording/${id}`, {
		inc: "artist-credits+aliases",
	});
	if (!recording || !mbid(recording.id))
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
		const recording = await get<
			MusicBrainzRecording & {
				relations?: { ended?: boolean; url?: { resource?: string } }[];
			}
		>(`recording/${id}`, { inc: "artist-credits+aliases+url-rels" }, true);
		if (!recording || mbid(recording.id) !== id) continue;
		const linked = recording.relations?.some(({ ended, url }) => {
			const link = !ended && url?.resource && findYouTubeLink(url.resource);
			return link && link.kind === "video" && link.id === videoId;
		});
		if (linked) matches.push(recording);
	}
	return matches;
}

export async function findPublicRecording(
	get: MusicBrainzGet,
	videoId: string,
	song: SourceSong,
	recordingHint?: string,
): Promise<RecordingResolution> {
	let linkError: unknown;
	const linked = await get<{ relations?: Relationship[] }>(
		"url",
		{
			resource: `https://www.youtube.com/watch?v=${videoId}`,
			inc: "recording-rels",
		},
		true,
	).catch((error: unknown) => {
		// Metadata search can still verify a match if the URL endpoint is busy.
		linkError = error;
		return undefined;
	});
	const ids = relationshipIds(linked?.relations ?? [], "recording");
	const names = song.credits.map(({ name }) => name);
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
	const result = await get<{ recordings?: MusicBrainzRecording[] }>(
		"recording",
		{
			query: `recording:${searchValue(song.searchTitle)} AND artist:${searchValue(song.credits[0].name)}`,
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
			{ inc: "artist-credits+aliases" },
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
) {
	const { matches } = matchRecordingArtists(
		recording,
		song.credits.map(({ name }) => name),
	);
	return reconcileSongCredits({
		...song,
		credits: song.credits.map((credit, index) => ({
			...credit,
			artistMbid: matches[index]?.id ?? credit.artistMbid,
		})),
	});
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

export async function findPublicArtist(
	get: MusicBrainzGet,
	source: SourceDetails,
) {
	const urls = [`https://www.youtube.com/channel/${source.id}`];
	const handle = source.snippet?.customUrl;
	if (handle?.startsWith("@"))
		urls.push(
			`https://www.youtube.com/@${encodeURIComponent(handle.slice(1))}`,
		);
	const matches = new Set<string>();
	for (const resource of urls) {
		const linked = await get<{ relations?: Relationship[] }>(
			"url",
			{ resource, inc: "artist-rels" },
			true,
		);
		for (const id of relationshipIds(linked?.relations ?? [], "artist"))
			matches.add(id);
	}
	return matches.size === 1 ? matches.values().next().value : undefined;
}

function youtubeChannelReference(
	resource: string,
): { filter: YouTubeSourceFilter; value: string } | undefined {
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
			{ filter: YouTubeSourceFilter; value: string }
		>();
		for (const relation of artist.relations ?? []) {
			if (relation.type !== type || relation.ended || !relation.url?.resource)
				continue;
			const reference = youtubeChannelReference(relation.url.resource);
			if (reference)
				references.set(`${reference.filter}:${reference.value}`, reference);
		}
		if (references.size > 4) return;
		const verified = new Map<string, SourceDetails>();
		let verifiedReferences = 0;
		for (const source of await Promise.all(
			[...references.values()].map(({ value, filter }) =>
				fetchChannel(value, filter),
			),
		)) {
			if (
				source &&
				source.status?.privacyStatus === "public" &&
				channelIdPattern.test(source.id)
			) {
				verifiedReferences++;
				verified.set(source.id, source);
			}
		}
		const candidates = [...verified.values()];
		const byName = candidates.filter((source) =>
			[source.snippet?.title, ...localizedTitles(source)].some((name) =>
				artistKeys.has(catalogIdentityKey(catalogArtistName(name))),
			),
		);
		const options =
			requireNameMatch ||
			candidates.length > 1 ||
			(references.size > 1 && verifiedReferences !== references.size)
				? byName
				: candidates;
		if (options.length > 1 || (candidates.length > 1 && !options.length))
			return;
		const channel = options[0];
		if (!channel) continue;
		const name = catalogArtistName(channel.snippet?.title);
		if (!name) return;
		return {
			youtubeId: channel.id,
			name,
			alternativeNames: catalogAliases(
				[...sourceArtistAliases(channel, name), ...artistNames],
				name,
			),
		};
	}
}

async function findArtistIds(get: MusicBrainzGet, name: string) {
	const nameQuery = searchValue(name);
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
