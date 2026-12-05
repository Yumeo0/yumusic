import { LruCache } from "../utils/lru-cache";
import {
	getCatalogYouTubeChannel,
	getCatalogYouTubeVideo,
} from "../youtube/catalog-source";
import type { CatalogTrack } from "./catalog";
import { trackCatalogActivity } from "./catalog-activity";
import { catalogAliases } from "./catalog-aliases";
import {
	CATALOG_RECORDING_CREDIT_VERSION,
	CATALOG_RECORDING_MATCH_VERSION,
	releaseCreditCheckKey,
} from "./catalog-policy";
import {
	catalogRecordingLinksFor,
	getCatalogMusicBrainz,
	prefetchRecordingHints,
	recordingHintFor,
} from "./catalog-recording-links";
import {
	catalogArtistName,
	findMusicBrainzArtistChannel,
	findPublicArtist,
	findPublicRecording,
	findReleaseCreditChannel,
	readPublicRecording,
	readRecordingMetadataHint,
	readSourceSong,
	reconcileRecordingCredits,
	reconcileSongCredits,
	resolveRecordingContributors,
	type SourceDetails,
	songCatalogMetadata,
	sourceArtistAliases,
} from "./catalog-resolver";
import type {
	CatalogArtistSnapshot,
	CatalogChannelCheck,
	CatalogVideoSnapshot,
} from "./catalog-submission";
import { mbid } from "./musicbrainz";
import { catalogIdentityKey } from "./recording-match";

type SourceSong = NonNullable<ReturnType<typeof readSourceSong>>;
type VideoInput = { source: SourceDetails; song: SourceSong };
const artistProfiles = new LruCache<string, CatalogArtistSnapshot>(512);
const channelsByArtist = new LruCache<string, CatalogArtistSnapshot | null>(
	512,
);

export async function collectCatalogSources(videoIds: string[]) {
	const sources = await trackCatalogActivity(videoIds, "youtube", () =>
		Promise.allSettled(
			videoIds.map(async (id): Promise<VideoInput | null> => {
				const source = await getCatalogYouTubeVideo(id);
				if (!source) return null;
				const song = readSourceSong(source);
				if (!song?.credits.length)
					throw new Error("YouTube returned incomplete song metadata");
				return { source, song };
			}),
		),
	);
	const readable = sources.flatMap((entry) =>
		entry.status === "fulfilled" && entry.value ? [entry.value] : [],
	);
	prefetchRecordingHints(
		readable.map(({ source }) => source.id),
		readable.flatMap(({ source, song }) =>
			song.upload === false &&
			song.durationMs &&
			song.searchTitle.length <= 200 &&
			song.credits[0].name.length <= 200
				? [
						{
							videoId: source.id,
							title: song.searchTitle,
							sourceTitle: song.sourceTitle,
							durationMs: song.durationMs,
							artists: song.credits.map(({ name }) => name),
						},
					]
				: [],
		),
	);
	return sources;
}

type ArtistAliases = {
	name?: string;
	aliases?: { name?: string; type?: string | null }[];
};

export async function collectCatalogArtist(
	channelId: string,
	knownArtist?: string,
	sourceHint?: SourceDetails,
	creditedName?: string,
): Promise<CatalogArtistSnapshot | undefined> {
	const remembered = artistProfiles.get(channelId);
	if (remembered && (!knownArtist || remembered.artistMbid === knownArtist))
		return remembered;
	const source = sourceHint ?? (await getCatalogYouTubeChannel(channelId));
	if (!source) return;
	const name = catalogArtistName(source.snippet?.title);
	if (!name) throw new Error("YouTube returned incomplete channel details");
	const corroborated =
		!creditedName ||
		catalogIdentityKey(name) === catalogIdentityKey(creditedName);
	const artistMbid =
		(corroborated ? knownArtist : undefined) ??
		(await findPublicArtist(getCatalogMusicBrainz, source));
	const details =
		artistMbid &&
		(await getCatalogMusicBrainz<ArtistAliases>(
			`artist/${artistMbid}`,
			{ inc: "aliases" },
			true,
		));
	const profile = {
		youtubeId: channelId,
		name,
		artistMbid,
		alternativeNames: catalogAliases(
			[
				...sourceArtistAliases(source, name),
				...(details
					? [
							details.name,
							...(details.aliases ?? [])
								.filter(
									({ type }) => type !== "Legal name" && type !== "Search hint",
								)
								.map(({ name }) => name),
						]
					: []),
			],
			name,
		),
	};
	artistProfiles.set(channelId, profile);
	return profile;
}

function primaryChannel(source: SourceDetails, channelId: string) {
	const { snippet } = source;
	if (snippet?.channelId !== channelId || !snippet.channelTitle) return;
	return {
		id: channelId,
		status: source.status,
		snippet: { title: snippet.channelTitle, customUrl: snippet.customUrl },
	};
}

export async function collectCatalogVideo(
	{ source, song }: VideoInput,
	prior?: CatalogTrack,
): Promise<CatalogVideoSnapshot> {
	return trackCatalogActivity([source.id], "musicbrainz", async () => {
		const known = new Map(
			prior?.credits.map((credit) => [catalogIdentityKey(credit.name), credit]),
		);
		const manual = prior?.editedAt ? prior.credits : undefined;
		const seeded = {
			...song,
			credits: manual?.length
				? manual.map(({ name, youtubeId, musicbrainzId, role }) => ({
						name,
						channelId: youtubeId,
						artistMbid: musicbrainzId,
						role: role ?? ("additional" as const),
					}))
				: song.credits.map((credit) => {
						const previous = known.get(catalogIdentityKey(credit.name));
						return {
							...credit,
							channelId: credit.channelId ?? previous?.youtubeId,
							artistMbid: previous?.musicbrainzId,
						};
					}),
		};
		const hint = manual ? undefined : await recordingHintFor(source.id);
		const metadataMatch =
			hint?.source === "metadata" &&
			(await readRecordingMetadataHint(getCatalogMusicBrainz, hint.id, seeded));
		const resolution = manual
			? { status: "no_match" as const }
			: metadataMatch
				? {
						status: "matched" as const,
						source: "metadata" as const,
						recording: metadataMatch,
					}
				: await findPublicRecording(
						getCatalogMusicBrainz,
						source.id,
						seeded,
						hint?.id,
						await catalogRecordingLinksFor(source.id),
					);
		const recording =
			resolution.status === "matched"
				? resolution.recording.relations
					? resolution.recording
					: await readPublicRecording(
							getCatalogMusicBrainz,
							resolution.recording.id,
							seeded.credits.map(({ name }) => name),
						)
				: undefined;
		const contributors = recording
			? await resolveRecordingContributors(
					getCatalogMusicBrainz,
					seeded,
					recording,
				)
			: undefined;
		const resolved = recording
			? reconcileRecordingCredits(seeded, recording, contributors)
			: reconcileSongCredits(seeded);

		const checkedArtistCredits: string[] = [];
		const artists = new Map<string, CatalogArtistSnapshot>();
		const channelChecks = new Map<string, CatalogChannelCheck>();
		for (const credit of resolved.credits) {
			if (credit.channelId) {
				const profile = await collectCatalogArtist(
					credit.channelId,
					credit.artistMbid,
					primaryChannel(source, credit.channelId),
					credit.name,
				);
				if (profile) {
					credit.artistMbid ??= profile.artistMbid;
					artists.set(profile.youtubeId, profile);
					if (profile.artistMbid && profile.artistMbid === credit.artistMbid)
						channelChecks.set(profile.artistMbid, {
							artistMbid: profile.artistMbid,
							channel: profile,
						});
				}
			}
			if (
				!manual &&
				!credit.channelId &&
				!credit.artistMbid &&
				song.upload === false
			) {
				const match = await findReleaseCreditChannel(
					getCatalogMusicBrainz,
					credit.name,
					getCatalogYouTubeChannel,
				);
				checkedArtistCredits.push(releaseCreditCheckKey(credit.name));
				if (match) {
					credit.artistMbid = match.artistMbid;
					channelsByArtist.set(match.artistMbid, match);
				}
			}
			const artistMbid = mbid(credit.artistMbid);
			if (artistMbid && !channelChecks.has(artistMbid)) {
				let found = channelsByArtist.get(artistMbid);
				if (found === undefined) {
					const channel = await findMusicBrainzArtistChannel(
						getCatalogMusicBrainz,
						artistMbid,
						getCatalogYouTubeChannel,
					);
					found = channel ? { ...channel, artistMbid } : null;
					channelsByArtist.set(artistMbid, found);
				}
				channelChecks.set(artistMbid, {
					artistMbid,
					channel: found ?? undefined,
				});
			}
		}

		const complete = reconcileSongCredits(resolved);
		const channels = new Map(
			complete.credits.map(({ channelId, artistMbid }) => [
				channelId,
				artistMbid,
			]),
		);
		const artistIds = new Set(
			complete.credits.map(({ artistMbid }) => artistMbid),
		);
		return {
			videoId: source.id,
			baseVerifiedAt: prior?.verifiedAt ?? null,
			metadata: {
				...songCatalogMetadata(source, complete, recording),
				titleMetadata: {
					...complete.titleMetadata,
					checkedArtistCredits,
					recordingCreditVersion: CATALOG_RECORDING_CREDIT_VERSION,
					recordingMatchVersion: CATALOG_RECORDING_MATCH_VERSION,
				},
				recordingChecked: true,
				recordingStatus: resolution.status,
				recordingMbid: recording?.id,
				recordingSource:
					resolution.status === "no_match" ? undefined : resolution.source,
				recordingCandidates:
					resolution.status === "ambiguous"
						? resolution.candidates.slice(0, 20)
						: undefined,
			},
			artists: [...artists.values()].filter(
				({ youtubeId, artistMbid }) =>
					channels.has(youtubeId) &&
					(!artistMbid || artistMbid === channels.get(youtubeId)),
			),
			channelChecks: [...channelChecks.values()].filter(({ artistMbid }) =>
				artistIds.has(artistMbid),
			),
		};
	});
}
