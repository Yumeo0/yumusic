import { createClient } from "npm:@supabase/supabase-js@2.119.2";
import { catalogAliases } from "../../../src/lib/music/catalog-aliases.ts";
import {
	affiliatedArtistCredit,
	CATALOG_ARTIST_CHANNEL_CHECK_VERSION,
	CATALOG_METADATA_VERSION,
	CATALOG_RECORDING_CREDIT_VERSION,
	CATALOG_RECORDING_MATCH_VERSION,
	releaseCreditCheckKey,
	shouldCheckCatalogMatch,
	shouldRetryCatalogRecording,
	uncheckedReleaseCredit,
	unresolvedCatalogArtistChannel,
} from "../../../src/lib/music/catalog-policy.ts";
import { mbid } from "../../../src/lib/music/musicbrainz.ts";
import { catalogIdentityKey } from "../../../src/lib/music/recording-match.ts";
import { readSongTitleMetadata } from "../../../src/lib/music/song-title-metadata.ts";
import type { Database } from "../../../src/lib/sync/database.types.ts";
import { isCatalogAdmin } from "../_shared/catalog-admin.ts";
import {
	catalogArtistName,
	channelIdPattern,
	fetchPublicSource,
	fetchPublicVideos,
	findMusicBrainzArtistChannel,
	findPublicArtist,
	findPublicRecording,
	findReleaseCreditChannel,
	musicBrainzProvider,
	readPublicRecording,
	readRecordingLinkedToVideo,
	readRecordingMetadataHint,
	readSourceSong,
	readTiming,
	reconcileRecordingCredits,
	reconcileSongCredits,
	resolveRecordingContributors,
	type SourceDetails,
	songCatalogMetadata,
	sourceArtistAliases,
	type Timing,
	videoIdPattern,
} from "./providers.ts";

// Supabase's Edge runtime supplies these values to the function.
// biome-ignore lint/correctness/noUndeclaredVariables: Supabase Edge runtime global.
const env = Deno.env;
const projectUrl = env.get("SUPABASE_URL");
const serverKey = env.get("SUPABASE_SERVICE_ROLE_KEY");
if (!projectUrl || !serverKey)
	throw new Error("Missing Supabase runtime configuration");
const admin = createClient<Database>(projectUrl, serverKey, {
	auth: { persistSession: false, autoRefreshToken: false },
});
const apiKey = env.get("YOUTUBE_DATA_API_KEY")?.trim();
const musicBrainzAgent =
	env.get("MUSIC_CATALOG_USER_AGENT")?.trim() ||
	"YuMusic/1.2.2 (https://git.yumeo.dev/Yumeo/YuMusic)";
if (!apiKey)
	console.warn("[music-catalog] YOUTUBE_DATA_API_KEY is not configured");
const trustedContributors = new Set(
	(env.get("MUSIC_CATALOG_TIMING_CONTRIBUTORS") ?? "")
		.split(",")
		.map((id: string) => id.trim())
		.filter(Boolean),
);
const cors = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Headers":
		"authorization, apikey, content-type, x-client-info, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
	"Access-Control-Allow-Methods": "POST, OPTIONS",
	"Cache-Control": "no-store",
};
const reply = (status: number, body: unknown) =>
	Response.json(body, { status, headers: cors });

function catalogRateLimited(followup: boolean) {
	const hour = 60 * 60_000;
	const seconds = Math.ceil((hour - (Date.now() % hour)) / 1_000);
	return Response.json(
		{ status: "rate_limited", followup },
		{
			status: 429,
			headers: {
				...cors,
				"Retry-After": String(seconds),
				"Access-Control-Expose-Headers": "Retry-After",
			},
		},
	);
}

const musicBrainz = musicBrainzProvider(async () => {
	const { data, error } = await admin.rpc(
		"reserve_music_catalog_provider_slot",
	);
	if (error) throw error;
	return data === true;
}, musicBrainzAgent);

function requireSuccess(result: { error: unknown }) {
	if (result.error) throw result.error;
}

async function allowWork(userId: string, followup = false) {
	const result = await admin.rpc("allow_music_catalog_submission", {
		p_user_id: userId,
		p_followup: followup,
	});
	requireSuccess(result);
	return result.data === true;
}

const artistChannelCreditColumns =
	"credited_name,channel_id,music_catalog_artists(musicbrainz_id,youtube_checked_at,youtube_check_version,music_catalog_artist_channels(verified_at))";
type ArtistChannelCredit = {
	credited_name: string;
	channel_id: string | null;
	music_catalog_artists: Parameters<typeof unresolvedCatalogArtistChannel>[0];
};

function seedSourceCredits(
	song: NonNullable<ReturnType<typeof readSourceSong>>,
	existing: ArtistChannelCredit[],
) {
	const known = new Map(
		existing.map((credit) => [
			catalogIdentityKey(credit.credited_name),
			credit,
		]),
	);
	return {
		...song,
		credits: song.credits.map((credit) => {
			const prior = known.get(catalogIdentityKey(credit.name));
			return {
				...credit,
				channelId: credit.channelId ?? prior?.channel_id ?? undefined,
				artistMbid: mbid(prior?.music_catalog_artists?.musicbrainz_id),
			};
		}),
	};
}

async function publishVideoSource(
	source: SourceDetails,
	song: NonNullable<ReturnType<typeof readSourceSong>>,
	checkedArtistCredits?: string[],
) {
	const metadata = songCatalogMetadata(source, song);
	metadata.titleMetadata = { ...metadata.titleMetadata, checkedArtistCredits };
	requireSuccess(
		await admin.rpc("publish_music_catalog_video", {
			p_youtube_id: source.id,
			p_metadata: metadata,
			p_highlight: null,
			p_trusted: false,
		}),
	);
}

async function withdrawVideo(videoId: string) {
	requireSuccess(
		await admin.rpc("withdraw_music_catalog_video", { p_youtube_id: videoId }),
	);
}

async function submitVideoSources(ids: string[], userId: string, key: string) {
	const leases = new Map<string, string>();
	try {
		const jobs = await Promise.allSettled(
			ids.map(async (id) => {
				const lease = await admin.rpc("claim_music_catalog_job", {
					p_kind: "video",
					p_key: id,
				});
				requireSuccess(lease);
				if (lease.data) leases.set(id, lease.data);
			}),
		);
		const failed = jobs.find((job) => job.status === "rejected");
		if (failed) throw failed.reason;
		if (!leases.size)
			return reply(200, {
				items: ids.map((videoId) => ({ videoId, status: "pending" })),
			});
		const existing = await admin
			.from("music_catalog_songs")
			.select(
				`youtube_id,verified_at,edited_at,metadata_version,title_metadata,music_catalog_song_credits(${artistChannelCreditColumns})`,
			)
			.in("youtube_id", [...leases.keys()]);
		requireSuccess(existing);
		const rows = new Map(existing.data?.map((row) => [row.youtube_id, row]));
		const needsSource = [...leases.keys()].filter((id) => {
			const row = rows.get(id);
			return (
				!row?.edited_at &&
				(!row?.verified_at ||
					row.metadata_version !== CATALOG_METADATA_VERSION ||
					!readSongTitleMetadata(row.title_metadata))
			);
		});
		if (needsSource.length && !(await allowWork(userId)))
			return catalogRateLimited(false);
		const sources = needsSource.length
			? await fetchPublicVideos(needsSource, key)
			: new Map<string, SourceDetails>();
		const requested = new Set(needsSource);
		const items = await Promise.all(
			ids.map(async (videoId) => {
				if (!leases.has(videoId)) return { videoId, status: "pending" };
				if (!requested.has(videoId)) return { videoId, status: "cached" };
				try {
					const source = sources.get(videoId);
					if (!source) {
						await withdrawVideo(videoId);
						return { videoId, status: "unavailable" };
					}
					const song = readSourceSong(source);
					if (song) {
						const prior = rows.get(videoId);
						await publishVideoSource(
							source,
							reconcileSongCredits(
								seedSourceCredits(
									song,
									prior?.music_catalog_song_credits ?? [],
								),
							),
							readSongTitleMetadata(prior?.title_metadata)
								?.checkedArtistCredits,
						);
						return { videoId, status: "recording_pending" };
					}
				} catch (error) {
					console.warn(
						"[music-catalog] Source publication pending",
						videoId,
						error instanceof Error
							? error.message
							: "Database operation failed",
					);
				}
				return { videoId, status: "pending" };
			}),
		);
		return reply(200, { items });
	} finally {
		await Promise.allSettled(
			[...leases].map(([id, token]) =>
				admin.rpc("release_music_catalog_job", {
					p_kind: "video",
					p_key: id,
					p_token: token,
				}),
			),
		);
	}
}

function pendingArtistChannels(credits: ArtistChannelCredit[]) {
	return [
		...new Set(
			credits.flatMap(({ music_catalog_artists }) => {
				const id = unresolvedCatalogArtistChannel(music_catalog_artists);
				return id ? [id] : [];
			}),
		),
	];
}

const artistLookupsPerRequest = 2;

async function resolveArtistChannels(artistIds: string[], key: string) {
	let pending = artistIds.length > artistLookupsPerRequest;
	for (const id of artistIds.slice(0, artistLookupsPerRequest)) {
		try {
			const job = await admin.rpc("claim_music_catalog_job", {
				p_kind: "musicbrainz_artist",
				p_key: id,
			});
			requireSuccess(job);
			if (!job.data) {
				pending = true;
				continue;
			}
			try {
				const channel = await findMusicBrainzArtistChannel(
					musicBrainz,
					id,
					(value, filter) => fetchPublicSource("channels", value, key, filter),
				);
				requireSuccess(
					await admin.rpc("save_music_catalog_musicbrainz_channel", {
						p_artist_mbid: id,
						p_youtube_id: channel?.youtubeId ?? null,
						p_name: channel?.name ?? null,
						p_alternative_names: channel?.alternativeNames ?? [],
						p_lookup_version: CATALOG_ARTIST_CHANNEL_CHECK_VERSION,
					}),
				);
			} finally {
				await admin.rpc("release_music_catalog_job", {
					p_kind: "musicbrainz_artist",
					p_key: id,
					p_token: job.data,
				});
			}
		} catch (error) {
			pending = true;
			console.warn(
				"[music-catalog] Artist channel lookup pending",
				id,
				error instanceof Error ? error.message : "Database operation failed",
			);
		}
	}
	return pending;
}

async function submitVideo(
	id: string,
	userId: string,
	key: string,
	timing?: Timing,
	catalogAdmin = false,
	recordingHint?: string,
	playback = false,
	sourceFirst = false,
	recordingHintSource?: "youtube_url" | "metadata",
) {
	const result = await admin
		.from("music_catalog_songs")
		.select(
			`upload,metadata_version,title_metadata,alternative_titles,alternative_titles_override,recording_mbid,recording_checked_at,recording_source,verified_at,edited_at,music_catalog_song_credits(${artistChannelCreditColumns})`,
		)
		.eq("youtube_id", id)
		.maybeSingle();
	requireSuccess(result);
	const existing = result.data;
	const savedTitle = readSongTitleMetadata(existing?.title_metadata);
	const creditsOutdated =
		savedTitle?.recordingCreditVersion !== CATALOG_RECORDING_CREDIT_VERSION;
	const matchOutdated =
		savedTitle?.recordingMatchVersion !== CATALOG_RECORDING_MATCH_VERSION;
	const checkedArtistCredits = new Set(
		creditsOutdated ? [] : savedTitle?.checkedArtistCredits,
	);
	const existingCredits = existing?.music_catalog_song_credits ?? [];
	const uncheckedCredits =
		existing?.upload === false && !existing.edited_at
			? existingCredits.filter((credit) =>
					uncheckedReleaseCredit(
						credit.credited_name,
						credit.channel_id,
						credit.music_catalog_artists?.musicbrainz_id,
						[...checkedArtistCredits],
					),
				)
			: [];
	const needsCreditArtists = uncheckedCredits.length > 0;
	const needsAffiliationCheck = uncheckedCredits.some(({ credited_name }) =>
		affiliatedArtistCredit(credited_name),
	);
	const needsMetadata =
		!savedTitle ||
		(!existing?.edited_at &&
			existing?.metadata_version !== CATALOG_METADATA_VERSION);
	const needsAliases = !(
		existing?.alternative_titles ?? existing?.alternative_titles_override
	);
	const needsRecording =
		!existing?.edited_at &&
		(needsMetadata ||
			needsAliases ||
			needsAffiliationCheck ||
			creditsOutdated ||
			matchOutdated ||
			!existing?.recording_checked_at ||
			(!existing.recording_mbid &&
				(!!recordingHint ||
					shouldRetryCatalogRecording(
						existing.recording_checked_at,
						savedTitle?.recordingMatchVersion,
					))));
	if (timing) {
		const published = await admin
			.from("music_catalog_highlights")
			.select("duration_ms")
			.eq("youtube_id", id)
			.eq("analyzer", timing.analyzer)
			.maybeSingle();
		requireSuccess(published);
		if (
			published.data &&
			Math.abs(published.data.duration_ms - timing.durationMs) <= 3_000
		)
			timing = undefined;
	}
	const pendingArtists = existing?.verified_at
		? pendingArtistChannels(existingCredits)
		: [];
	const needsVideo =
		needsMetadata ||
		needsAliases ||
		needsRecording ||
		needsCreditArtists ||
		timing;
	if (!needsVideo && !pendingArtists.length)
		return reply(200, { status: "cached" });
	const followup =
		playback ||
		!!recordingHint ||
		(!!existing?.verified_at &&
			(needsRecording || needsCreditArtists || pendingArtists.length > 0));
	if (!(await allowWork(userId, followup))) return catalogRateLimited(followup);
	if (!needsVideo) {
		const pending = await resolveArtistChannels(pendingArtists, key);
		return reply(pending ? 202 : 200, {
			status: pending ? "artist_pending" : "accepted",
		});
	}
	const publicVideo = await fetchPublicSource("videos", id, key);
	if (!publicVideo) {
		await withdrawVideo(id);
		return reply(200, { status: "unavailable" });
	}
	const song = readSourceSong(publicVideo);
	if (!song) return reply(502, { status: "source_metadata_unavailable" });
	if (
		timing &&
		(!song.durationMs || Math.abs(song.durationMs - timing.durationMs) > 3_000)
	) {
		timing = undefined;
		if (!needsMetadata && !needsAliases && !needsRecording)
			return reply(422, { status: "timing_duration_mismatch" });
	}
	// Retain verified credit identities across both source publication and matching.
	const seeded = seedSourceCredits(song, existingCredits);
	const sourceCredits = reconcileSongCredits(seeded);
	if (
		sourceFirst &&
		(needsMetadata || !existing?.verified_at) &&
		!existing?.edited_at &&
		!timing
	) {
		// Publish the verified source before queuing the slower MusicBrainz work.
		await publishVideoSource(
			publicVideo,
			sourceCredits,
			savedTitle?.checkedArtistCredits,
		);
		return reply(202, { status: "recording_pending" });
	}
	let resolution: Awaited<ReturnType<typeof findPublicRecording>> | undefined;
	if (needsRecording) {
		try {
			const publishedRecording = mbid(existing?.recording_mbid);
			const linked = existing?.recording_source === "youtube_url";
			const names = song.credits.map(({ name }) => name);
			const discoverRecording =
				!publishedRecording || (matchOutdated && !linked);
			const hinted =
				discoverRecording && recordingHint && recordingHintSource
					? recordingHintSource === "youtube_url"
						? await readRecordingLinkedToVideo(
								musicBrainz,
								recordingHint,
								id,
								names,
							)
						: await readRecordingMetadataHint(musicBrainz, recordingHint, song)
					: undefined;
			const latest =
				hinted && recordingHintSource
					? {
							status: "matched" as const,
							source: recordingHintSource,
							recording: hinted,
						}
					: discoverRecording
						? await findPublicRecording(musicBrainz, id, song, recordingHint)
						: undefined;
			resolution =
				latest?.status === "matched" || !publishedRecording
					? latest
					: {
							status: "matched",
							source: linked ? "youtube_url" : "metadata",
							recording: await readPublicRecording(
								musicBrainz,
								publishedRecording,
								names,
							),
						};
		} catch {
			// Store the YouTube metadata even when the MusicBrainz check will retry.
		}
	}
	const recording =
		resolution?.status === "matched" ? resolution.recording : undefined;
	let contributorLookupPending = false;
	const contributors = recording
		? await resolveRecordingContributors(musicBrainz, seeded, recording).catch(
				() => {
					contributorLookupPending = true;
					return undefined;
				},
			)
		: undefined;
	let reconciled = recording
		? reconcileRecordingCredits(seeded, recording, contributors)
		: sourceCredits;
	const resolvedChannels = [];
	let fallbackPending = false;
	if (song.upload === false && !existing?.edited_at) {
		const candidates = reconciled.credits
			.filter(
				({ name, channelId, artistMbid }) =>
					!channelId &&
					!artistMbid &&
					!checkedArtistCredits.has(releaseCreditCheckKey(name)),
			)
			.sort(
				(a, b) => Number(b.role === "featured") - Number(a.role === "featured"),
			);
		fallbackPending = candidates.length > artistLookupsPerRequest;
		for (const credit of candidates.slice(0, artistLookupsPerRequest)) {
			try {
				const match = await findReleaseCreditChannel(
					musicBrainz,
					credit.name,
					(value, filter) => fetchPublicSource("channels", value, key, filter),
				);
				checkedArtistCredits.add(releaseCreditCheckKey(credit.name));
				if (match) {
					credit.artistMbid = match.artistMbid;
					resolvedChannels.push(match);
				}
			} catch (error) {
				fallbackPending = true;
				console.warn(
					"[music-catalog] Release credit lookup pending",
					id,
					error instanceof Error ? error.message : "Database operation failed",
				);
			}
		}
		if (resolvedChannels.length) reconciled = reconcileSongCredits(reconciled);
	}
	let trusted = catalogAdmin || trustedContributors.has(userId);
	if (timing && !trusted) {
		const result = await admin.rpc("catalog_is_trusted_user", {
			p_user_id: userId,
		});
		requireSuccess(result);
		trusted = result.data === true;
	}
	const metadata =
		(!needsRecording || !existing?.recording_mbid || !!recording) &&
		(needsMetadata ||
			needsAliases ||
			resolution ||
			!existing?.verified_at ||
			checkedArtistCredits.size !==
				(savedTitle?.checkedArtistCredits?.length ?? 0))
			? {
					...songCatalogMetadata(publicVideo, reconciled, recording),
					titleMetadata: {
						...reconciled.titleMetadata,
						checkedArtistCredits: [...checkedArtistCredits].slice(-32),
						recordingCreditVersion:
							resolution && !contributorLookupPending
								? CATALOG_RECORDING_CREDIT_VERSION
								: savedTitle?.recordingCreditVersion,
						recordingMatchVersion: resolution
							? CATALOG_RECORDING_MATCH_VERSION
							: savedTitle?.recordingMatchVersion,
					},
					recordingMbid: recording?.id,
					recordingChecked: !!resolution,
					recordingStatus: resolution?.status,
					recordingSource:
						resolution?.status === "no_match" ? undefined : resolution?.source,
					recordingCandidates:
						resolution?.status === "ambiguous"
							? resolution.candidates
							: undefined,
				}
			: undefined;
	if (metadata || timing)
		requireSuccess(
			await admin.rpc("publish_music_catalog_video", {
				p_youtube_id: id,
				p_metadata: metadata ?? null,
				p_highlight: timing ?? null,
				p_trusted: trusted,
			}),
		);
	for (const channel of resolvedChannels)
		requireSuccess(
			await admin.rpc("save_music_catalog_musicbrainz_channel", {
				p_artist_mbid: channel.artistMbid,
				p_youtube_id: channel.youtubeId,
				p_name: channel.name,
				p_alternative_names: channel.alternativeNames,
				p_lookup_version: CATALOG_ARTIST_CHANNEL_CHECK_VERSION,
			}),
		);
	let channelsPending = false;
	if (metadata) {
		const published = await admin
			.from("music_catalog_songs")
			.select(
				`recording_mbid,edited_at,music_catalog_song_credits(${artistChannelCreditColumns})`,
			)
			.eq("youtube_id", id)
			.maybeSingle();
		requireSuccess(published);
		if (
			resolution?.status === "matched" &&
			!existing?.recording_mbid &&
			published.data?.recording_mbid === resolution.recording.id &&
			!published.data.edited_at
		)
			console.info(
				"[music-catalog] Published recording match",
				id,
				resolution.recording.id,
				resolution.source,
			);
		// Let the app read the new recording and artist IDs before channel discovery.
		channelsPending =
			pendingArtistChannels(published.data?.music_catalog_song_credits ?? [])
				.length > 0;
	} else if (pendingArtists.length) {
		channelsPending = await resolveArtistChannels(pendingArtists, key);
	}
	if (needsRecording && !resolution)
		return reply(202, { status: "recording_pending" });
	if (channelsPending || fallbackPending || contributorLookupPending)
		return reply(202, { status: "artist_pending" });
	return reply(200, { status: "accepted" });
}

async function submitArtist(id: string, userId: string, key: string) {
	const result = await admin
		.from("music_catalog_artist_channels")
		.select(
			"checked_at,verified_at,edited_at,alternative_names,alternative_names_override,music_catalog_artists(musicbrainz_id)",
		)
		.eq("youtube_id", id)
		.maybeSingle();
	requireSuccess(result);
	const existing = result.data;
	const existingMatch =
		existing?.music_catalog_artists?.musicbrainz_id ?? undefined;
	const needsAliases = !(
		existing?.alternative_names ?? existing?.alternative_names_override
	);
	const needsMatch =
		!existing?.edited_at &&
		(!existing?.verified_at ||
			(!existingMatch && shouldCheckCatalogMatch(existing?.checked_at)));
	if (existing?.verified_at && !needsAliases && !needsMatch)
		return reply(200, { status: "cached" });
	if (!(await allowWork(userId))) return catalogRateLimited(false);
	const artist = await fetchPublicSource("channels", id, key);
	if (!artist) {
		requireSuccess(
			await admin.rpc("withdraw_music_catalog_artist", { p_youtube_id: id }),
		);
		return reply(200, { status: "unavailable" });
	}
	const name = catalogArtistName(artist.snippet?.title);
	if (!name) return reply(502, { status: "source_metadata_unavailable" });
	let match = existingMatch;
	let matchChecked = false;
	if (needsMatch) {
		try {
			match = await findPublicArtist(musicBrainz, artist);
			matchChecked = true;
		} catch {
			// Publish verified names while the artist lookup can retry.
		}
	}
	const details = match
		? await musicBrainz<{
				name?: string;
				aliases?: Array<{ name?: string; type?: string | null }>;
			}>(`artist/${match}`, { inc: "aliases" }).catch(() => undefined)
		: undefined;
	const alternatives = catalogAliases(
		[
			...sourceArtistAliases(artist, name),
			details?.name,
			...(details?.aliases ?? [])
				.filter(({ type }) => type !== "Legal name" && type !== "Search hint")
				.map(({ name }) => name),
		],
		name,
	);
	requireSuccess(
		await admin.rpc("publish_music_catalog_artist_names", {
			p_youtube_id: id,
			p_name: name,
			p_musicbrainz_id: match ?? null,
			p_alternative_names: alternatives,
			p_match_checked: matchChecked,
		}),
	);
	if (needsMatch && !matchChecked)
		return reply(202, { status: "artist_pending" });
	return reply(200, { status: "accepted" });
}

function parseRequest(input: unknown) {
	if (!input || typeof input !== "object") return;
	const {
		videoId,
		sourceVideos,
		channelId,
		highlight,
		recordingHint,
		recordingHintSource,
		playback,
		sourceFirst,
	} = input as Record<string, unknown>;
	if (sourceVideos !== undefined) {
		if (
			Array.isArray(sourceVideos) &&
			sourceVideos.length > 0 &&
			sourceVideos.length <= 50 &&
			sourceVideos.every(
				(id): id is string => typeof id === "string" && videoIdPattern.test(id),
			) &&
			[
				videoId,
				channelId,
				highlight,
				recordingHint,
				recordingHintSource,
				playback,
				sourceFirst,
			].every((field) => field === undefined)
		)
			return { kind: "sources" as const, ids: [...new Set(sourceVideos)] };
		return;
	}
	if (
		typeof videoId === "string" &&
		videoIdPattern.test(videoId) &&
		channelId === undefined
	) {
		const timing = readTiming(highlight);
		const hint = mbid(recordingHint);
		const hintSource =
			recordingHintSource === "youtube_url" ||
			recordingHintSource === "metadata"
				? recordingHintSource
				: undefined;
		if (
			(highlight === undefined || timing) &&
			(recordingHint === undefined || hint) &&
			(recordingHintSource === undefined || (hintSource && hint)) &&
			(playback === undefined || typeof playback === "boolean") &&
			(sourceFirst === undefined || typeof sourceFirst === "boolean")
		)
			return {
				kind: "video" as const,
				id: videoId,
				timing,
				recordingHint: hint,
				recordingHintSource: hintSource,
				playback: playback === true,
				sourceFirst: sourceFirst === true,
			} as const;
	}
	if (
		typeof channelId === "string" &&
		channelIdPattern.test(channelId) &&
		videoId === undefined &&
		highlight === undefined &&
		recordingHint === undefined &&
		recordingHintSource === undefined &&
		playback === undefined &&
		sourceFirst === undefined
	)
		return { kind: "artist" as const, id: channelId };
}

// biome-ignore lint/correctness/noUndeclaredVariables: Supabase Edge runtime global.
Deno.serve(async (request: Request) => {
	if (request.method === "OPTIONS")
		return new Response(null, { headers: cors });
	if (request.method !== "POST")
		return reply(405, { status: "method_not_allowed" });
	const authorization = request.headers.get("Authorization");
	if (!authorization?.startsWith("Bearer "))
		return reply(401, { status: "sign_in_required" });
	const {
		data: { user },
		error,
	} = await admin.auth.getUser(authorization.slice(7));
	if (error || !user || user.is_anonymous)
		return reply(401, { status: "sign_in_required" });
	let input: ReturnType<typeof parseRequest>;
	try {
		const body = await request.text();
		if (body.length > 2_048) return reply(413, { status: "request_too_large" });
		input = parseRequest(JSON.parse(body));
	} catch {
		return reply(400, { status: "invalid_request" });
	}
	if (!input) return reply(400, { status: "invalid_request" });
	if (!apiKey) return reply(503, { status: "youtube_key_unconfigured" });
	let token: string | null = null;
	try {
		if (input.kind === "sources")
			return await submitVideoSources(input.ids, user.id, apiKey);
		const lease = await admin.rpc("claim_music_catalog_job", {
			p_kind: input.kind,
			p_key: input.id,
		});
		requireSuccess(lease);
		token = lease.data;
		if (!token) return reply(202, { status: "pending" });
		return input.kind === "video"
			? await submitVideo(
					input.id,
					user.id,
					apiKey,
					input.timing,
					!!input.timing && (await isCatalogAdmin(user)),
					input.recordingHint,
					input.playback,
					input.sourceFirst,
					input.recordingHintSource,
				)
			: await submitArtist(input.id, user.id, apiKey);
	} catch (error) {
		console.warn(
			"[music-catalog] catalog job failed",
			error instanceof Error ? error.message : "Database operation failed",
		);
		return reply(503, { status: "temporarily_unavailable" });
	} finally {
		if (token && input.kind !== "sources")
			await admin.rpc("release_music_catalog_job", {
				p_kind: input.kind,
				p_key: input.id,
				p_token: token,
			});
	}
});
