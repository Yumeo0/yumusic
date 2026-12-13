import { beforeEach, expect, spyOn, test } from "bun:test";
import type { Session } from "@supabase/supabase-js";
import * as syncClient from "../sync/client";
import { supabase, type watchSyncAccount } from "../sync/client";
import * as youtubeAccount from "../sync/youtube-account";
import {
	getYouTubeSyncAccount,
	setYouTubeSyncAccount,
} from "../sync/youtube-account";
import * as youtubeSource from "../youtube/catalog-source";
import * as catalog from "./catalog";
import {
	cachedCatalogTrack,
	contributeCatalogBrowseTarget,
	getCatalogTrack,
	refreshCatalogTrack,
	watchCatalogTrack,
} from "./catalog";
import {
	catalogActivitySnapshot,
	rememberCatalogActivityTitles,
	watchCatalogActivity,
} from "./catalog-activity";
import {
	loadCatalogVideoIds,
	queueCatalogBrowseTargets,
	startCatalogBrowseQueue,
	watchCatalogBrowseVideo,
} from "./catalog-browse";
import * as catalogRecordingLinks from "./catalog-recording-links";
import { readCatalogVideoSnapshot } from "./catalog-submission";

beforeEach(() => {
	const prefetch = spyOn(
		catalogRecordingLinks,
		"prefetchRecordingHints",
	).mockImplementation(() => undefined);
	return () => prefetch.mockRestore();
});

test("catalog sources require public visibility even when streaming is unavailable", () => {
	const video = {
		basic_info: {
			id: "PrivateX001",
			title: "Local only",
			is_private: true,
			is_unlisted: false,
		},
		playability_status: { status: "OK" },
	} as Parameters<typeof youtubeSource.rememberCatalogYouTubeVideo>[0];
	expect(youtubeSource.rememberCatalogYouTubeVideo(video)).toBeUndefined();
	video.basic_info.is_private = false;
	video.basic_info.is_unlisted = true;
	expect(youtubeSource.rememberCatalogYouTubeVideo(video)).toBeUndefined();
	video.basic_info.is_unlisted = false;
	expect(youtubeSource.rememberCatalogYouTubeVideo(video)?.id).toBe(
		video.basic_info.id,
	);
	if (!video.playability_status) throw new Error("Missing fixture status");
	video.playability_status.status = "UNPLAYABLE";
	expect(youtubeSource.rememberCatalogYouTubeVideo(video)?.id).toBe(
		video.basic_info.id,
	);
	video.basic_info.is_unlisted = undefined;
	expect(youtubeSource.rememberCatalogYouTubeVideo(video)).toBeUndefined();
});

test.each(["source", "enrichment"] as const)(
	"preloading a collection batches client lookups for %s work",
	async (mode) => {
		const videoIds =
			mode === "source"
				? ["BatchSong01", "BatchSong02", "BatchSong03"]
				: ["EnrichSong1", "EnrichSong2", "EnrichSong3"];
		const windowBefore = Object.getOwnPropertyDescriptor(globalThis, "window");
		Object.defineProperty(globalThis, "window", {
			configurable: true,
			value: new EventTarget(),
		});
		const connect =
			Promise.withResolvers<Parameters<typeof watchSyncAccount>[0]>();
		const account = spyOn(syncClient, "watchSyncAccount").mockImplementation(
			(onChange) => {
				connect.resolve(onChange);
				return () => undefined;
			},
		);
		const matches = spyOn(
			youtubeAccount,
			"matchesYouTubeAccount",
		).mockReturnValue(true);
		const cooldown = spyOn(
			catalog,
			"catalogContributionResumeAt",
		).mockReturnValue(0);
		const tracks = new Map(
			videoIds.map((videoId) => [
				videoId,
				{
					videoId,
					title: "Verified song",
					artistCredit: "Artist",
					credits: [],
					metadataVersion: catalog.CATALOG_METADATA_VERSION,
					verifiedAt: new Date().toISOString(),
				},
			]),
		);
		const cache = spyOn(catalog, "cachedCatalogTrack").mockImplementation(
			(id) => (mode === "enrichment" ? tracks.get(id) : undefined),
		);
		const collected = Promise.withResolvers<string[]>();
		const finish = Promise.withResolvers<void>();
		const lookup = spyOn(catalog, "lookupCatalogTracks").mockImplementation(
			async () => {
				return mode === "enrichment" ? [...tracks.values()] : [];
			},
		);
		const bulk = spyOn(
			catalog,
			"contributeCatalogVideoSources",
		).mockImplementation(async (ids) => {
			collected.resolve(ids);
			await finish.promise;
			return new Map(ids.map((id) => [id, "unavailable" as const]));
		});
		const stop = startCatalogBrowseQueue();
		try {
			rememberCatalogActivityTitles(
				videoIds.map((id, index) => ({ id, title: `Song ${index + 1}` })),
			);
			await loadCatalogVideoIds([...videoIds, videoIds[0]]);
			expect(bulk).not.toHaveBeenCalled();
			expect(catalogActivitySnapshot().queue).toEqual(
				videoIds.map((videoId, index) => ({
					videoId,
					title: `Song ${index + 1}`,
					reason: "account",
				})),
			);
			(await connect.promise)({ user: { id: "batch-owner" } } as Session);
			expect(await collected.promise).toEqual(videoIds);
			expect(
				catalogActivitySnapshot().queue.map(({ reason }) => reason),
			).toEqual(["queued", "queued", "queued"]);
			expect(bulk).toHaveBeenCalledTimes(1);
			expect(bulk.mock.calls[0]?.[0]).toEqual(videoIds);
			expect(lookup.mock.calls[0]?.[0].videoIds).toEqual(videoIds);
		} finally {
			stop();
			finish.resolve();
			expect(catalogActivitySnapshot().queue).toEqual([]);
			for (const spy of [account, matches, cooldown, cache, lookup, bulk])
				spy.mockRestore();
			if (windowBefore)
				Object.defineProperty(globalThis, "window", windowBefore);
			else Reflect.deleteProperty(globalThis, "window");
		}
	},
);

test("the client submits a complete song and linked artist snapshot", async () => {
	const videoId = "tLfXkvQ-ZDg";
	const recording = "d885830c-1c4c-47e5-ae8d-457e66764383";
	const artistMbid = "439f95cd-0799-4090-b6e3-f2a9fa331fcb";
	const channelId = "UCFuipONWugAXoz4eqzuaN3A";
	const owner = "test-catalog-account";
	const email = "test@example.com";
	const windowBefore = Object.getOwnPropertyDescriptor(globalThis, "window");
	const accountBefore = getYouTubeSyncAccount();
	Object.defineProperty(globalThis, "window", {
		configurable: true,
		value: new EventTarget(),
	});
	setYouTubeSyncAccount({ status: "ready", email });
	const source = spyOn(
		youtubeSource,
		"getCatalogYouTubeVideo",
	).mockResolvedValue({
		id: videoId,
		status: { privacyStatus: "public" },
		snippet: {
			title: "Catalog song",
			channelId,
			channelTitle: "Fixture artist - Topic",
			description:
				"Provided to YouTube by Fixture\n\nCatalog song · Fixture artist\n\nAuto-generated by YouTube.",
		},
		contentDetails: { duration: "PT3M" },
	});
	const musicBrainz = spyOn(
		catalogRecordingLinks,
		"getCatalogMusicBrainz",
	).mockImplementation(async <T>(path: string) => {
		if (path === "url")
			return { relations: [{ recording: { id: recording } }] } as T;
		if (path === `recording/${recording}`)
			return {
				id: recording,
				title: "Catalog song",
				aliases: [
					{
						name: "試験曲",
						type: "Recording name",
						locale: "ja",
						primary: true,
					},
					{ name: "Catalog typo", type: "Search hint" },
				],
				relations: [],
				"artist-credit": [
					{
						name: "Fixture artist",
						artist: { name: "Fixture artist", id: artistMbid },
					},
				],
			} as T;
		if (path === `artist/${artistMbid}`)
			return {
				name: "Fixture artist",
				aliases: [
					{ name: "An alias", type: "Artist name", locale: "en" },
					{ name: "A legal name", type: "Legal name" },
					{ name: "An old spelling", type: null },
				],
			} as T;
		throw new Error(`Unexpected client lookup ${path}`);
	});
	const sessionResult: Awaited<ReturnType<typeof supabase.auth.getSession>> = {
		data: {
			session: {
				access_token: "test",
				refresh_token: "test-refresh",
				token_type: "bearer",
				expires_in: 3_600,
				user: {
					id: owner,
					aud: "authenticated",
					created_at: new Date().toISOString(),
					app_metadata: {},
					user_metadata: {},
					identities: [
						{
							id: owner,
							identity_id: owner,
							user_id: owner,
							provider: "google",
							identity_data: { email },
						},
					],
				},
			},
		},
		error: null,
	};
	const session = spyOn(supabase.auth, "getSession").mockResolvedValue(
		sessionResult,
	);
	const watch = spyOn(syncClient, "watchSyncAccount").mockImplementation(
		(onChange: Parameters<typeof watchSyncAccount>[0]) => {
			onChange(sessionResult.data.session);
			return () => undefined;
		},
	);
	const requests: unknown[] = [];
	Object.defineProperty(supabase, "functions", {
		configurable: true,
		value: {
			async invoke(_name: string, { body }: { body: unknown }) {
				requests.push(body);
				return {
					data: { items: [{ videoId, status: "accepted" }] },
					error: null,
				};
			},
		},
	});
	const query = {
		select: () => query,
		in: () => query,
		abortSignal: () => query,
		overrideTypes: async () => ({
			data: [
				{
					youtube_id: videoId,
					title: "美人局",
					recording_mbid: recording,
					music_catalog_song_credits: [],
				},
			],
			error: null,
		}),
	};
	const from = spyOn(supabase, "from").mockReturnValue(query as never);
	const stopQueue = startCatalogBrowseQueue();
	const published = Promise.withResolvers<string | undefined>();
	const unsubscribe = watchCatalogTrack(videoId, () =>
		published.resolve(cachedCatalogTrack(videoId)?.recording),
	);
	try {
		expect(
			await contributeCatalogBrowseTarget(
				{ videoId },
				owner,
				new AbortController().signal,
			),
		).toBe("accepted");
		expect(await published.promise).toBe(recording);
		expect(requests).toHaveLength(1);
		const payload = requests[0] as { videos: unknown[] };
		const snapshot = readCatalogVideoSnapshot(payload.videos[0]);
		expect(snapshot).toMatchObject({
			videoId,
			metadata: {
				title: "Catalog song",
				recordingMbid: recording,
				credits: [{ name: "Fixture artist", artistMbid, channelId }],
				alternativeTitles: ["試験曲"],
				titleType: "translation",
				alternativeTitleEntries: [
					{ value: "試験曲", type: "original", language: "ja", primary: true },
				],
				recordingAliases: {
					recordingMbid: recording,
					aliases: [
						{
							name: "試験曲",
							type: "Recording name",
							locale: "ja",
							primary: true,
						},
						{ name: "Catalog typo", type: "Search hint" },
					],
				},
				artistAliases: [
					{
						artistMbid,
						aliases: [
							{ name: "An alias", type: "Artist name", locale: "en" },
							{ name: "A legal name", type: "Legal name" },
							{ name: "An old spelling", type: null },
						],
					},
				],
			},
			artists: [
				{
					youtubeId: channelId,
					artistMbid,
					alternativeNames: ["An alias", "An old spelling"],
					nameType: "original",
					alternativeNameEntries: [
						{ value: "An alias", type: "alias", language: "en" },
						{ value: "A legal name", type: "legal" },
						{ value: "An old spelling", type: "alias" },
					],
				},
			],
			channelChecks: [{ artistMbid, channel: { youtubeId: channelId } }],
		});
		for (const invalid of [
			{ titleLanguage: "!" },
			{ titleType: "legal" },
			{ alternativeTitleEntries: [{ value: "Invalid", type: "legal" }] },
		]) {
			expect(
				readCatalogVideoSnapshot({
					...snapshot,
					metadata: { ...snapshot?.metadata, ...invalid },
				}),
			).toBeUndefined();
		}
		expect(from).toHaveBeenCalledWith("music_catalog_songs");
		expect((await getCatalogTrack(videoId))?.recording).toBe(recording);
	} finally {
		unsubscribe();
		stopQueue();
		watch.mockRestore();
		from.mockRestore();
		Reflect.deleteProperty(supabase, "functions");
		session.mockRestore();
		source.mockRestore();
		musicBrainz.mockRestore();
		setYouTubeSyncAccount(accountBefore);
		if (windowBefore) Object.defineProperty(globalThis, "window", windowBefore);
		else Reflect.deleteProperty(globalThis, "window");
	}
});

test("clearing a correction updates the shared song even if an older request finishes last", async () => {
	const videoId = "ClearSong01";
	const editedAt = "2026-12-05";
	const edited = {
		youtube_id: videoId,
		title: "Corrected",
		edited_at: editedAt as string | null,
		music_catalog_song_credits: [],
	};
	const restored: typeof edited = {
		...edited,
		title: "Published original",
		edited_at: null,
	};
	const late = Promise.withResolvers<{
		data: (typeof edited)[];
		error: null;
	}>();
	const query = {
		select: () => query,
		in: () => query,
		abortSignal: () => query,
		overrideTypes: () => Promise.resolve({ data: [restored], error: null }),
	};
	const read = spyOn(query, "overrideTypes")
		.mockResolvedValueOnce({ data: [edited], error: null })
		.mockReturnValueOnce(late.promise);
	const from = spyOn(supabase, "from").mockReturnValue(query as never);
	try {
		expect((await refreshCatalogTrack(videoId))?.editedAt).toBe(editedAt);
		const olderRequest = refreshCatalogTrack(videoId);
		expect((await refreshCatalogTrack(videoId))?.title).toBe(restored.title);
		late.resolve({ data: [edited], error: null });
		expect((await olderRequest)?.title).toBe(restored.title);
		expect(cachedCatalogTrack(videoId)?.editedAt).toBeUndefined();
	} finally {
		late.resolve({ data: [edited], error: null });
		from.mockRestore();
		read.mockRestore();
	}
});

test("catalog jobs resume after a publication pause and prioritize a newly opened row", async () => {
	const ids = ["BrowseSong1", "BrowseSong2"];
	const windowDescriptor = Object.getOwnPropertyDescriptor(
		globalThis,
		"window",
	);
	if (!windowDescriptor)
		Object.defineProperty(globalThis, "window", {
			value: new EventTarget(),
			configurable: true,
		});
	const originalStorage = Object.getOwnPropertyDescriptor(
		globalThis,
		"localStorage",
	);
	const storage = new Map<string, string>();
	Object.defineProperty(globalThis, "localStorage", {
		configurable: true,
		value: {
			getItem: (key: string) => storage.get(key) ?? null,
			setItem: (key: string, value: string) => storage.set(key, value),
			removeItem: (key: string) => storage.delete(key),
		},
	});
	const watchAccount = spyOn(syncClient, "watchSyncAccount").mockImplementation(
		(onChange) => {
			onChange({ user: { id: "browse-owner" } } as Session);
			return () => undefined;
		},
	);
	const matches = spyOn(
		youtubeAccount,
		"matchesYouTubeAccount",
	).mockReturnValue(true);
	let resumeAt = 0;
	const cooldown = spyOn(
		catalog,
		"catalogContributionResumeAt",
	).mockImplementation(() => resumeAt);
	let musicBrainzResumeAt = 0;
	const musicBrainzCooldown = spyOn(
		catalogRecordingLinks,
		"catalogMusicBrainzResumeAt",
	).mockImplementation(() => musicBrainzResumeAt);
	const retrying = Promise.withResolvers<void>();
	const paused = Promise.withResolvers<void>();
	const stopWatching = watchCatalogActivity(() => {
		const { queue } = catalogActivitySnapshot();
		if (queue.some(({ reason }) => reason === "limit")) paused.resolve();
		if (queue.some(({ reason }) => reason === "retry")) retrying.resolve();
	});
	const submitted: unknown[] = [];
	const submit = spyOn(
		catalog,
		"contributeCatalogVideoSources",
	).mockImplementation(async (videoIds) => {
		submitted.push(videoIds);
		if (submitted.length === 1) {
			resumeAt = Date.now() + 100;
			return "paused";
		}
		musicBrainzResumeAt = Date.now() + 1_000;
		return new Map(
			videoIds.map((id) => [
				id,
				id === ids[1]
					? { retry: "musicbrainz" as const }
					: ("unavailable" as const),
			]),
		);
	});
	let stopCatalogQueue = startCatalogBrowseQueue();
	let unwatchVisible: (() => void) | undefined;
	try {
		queueCatalogBrowseTargets(ids.map((videoId) => ({ videoId })));
		await paused.promise;
		expect(catalogActivitySnapshot().queue).toEqual(
			ids.map((videoId) => ({
				videoId,
				title: undefined,
				reason: "limit",
				resumeAt,
			})),
		);
		stopCatalogQueue();
		unwatchVisible = watchCatalogBrowseVideo(ids[1]);
		stopCatalogQueue = startCatalogBrowseQueue();
		await retrying.promise;
		expect(submitted).toEqual([ids, [ids[1], ids[0]]]);
		expect(catalogActivitySnapshot().queue).toEqual([
			{
				videoId: ids[1],
				title: undefined,
				reason: "retry",
				stage: "musicbrainz",
				resumeAt: musicBrainzResumeAt,
			},
		]);
		expect(
			JSON.parse(storage.get("yumusic:catalog-browse:browse-owner") ?? "[]"),
		).toMatchObject([{ attempts: 0, readyAt: musicBrainzResumeAt }]);
	} finally {
		stopWatching();
		unwatchVisible?.();
		stopCatalogQueue();
		for (const spy of [
			watchAccount,
			matches,
			cooldown,
			musicBrainzCooldown,
			submit,
		])
			spy.mockRestore();
		if (originalStorage)
			Object.defineProperty(globalThis, "localStorage", originalStorage);
		else Reflect.deleteProperty(globalThis, "localStorage");
		if (!windowDescriptor) Reflect.deleteProperty(globalThis, "window");
	}
});
test("catalog reads merge typed names, legacy spellings and matching recording aliases", async () => {
	const videoId = "CatalogID01";
	const recording = "d885830c-1c4c-47e5-ae8d-457e66764383";
	const channelId = "UC0123456789012345678901";
	const artist = {
		id: "artist-id",
		name: "Blume",
		name_type: "original",
		name_language: "de",
		alternative_name_entries: [
			{ value: "Flower", language: "en", type: "translation" },
		],
		alternative_names: ["FLOWER", "Blümchen"],
		musicbrainz_aliases: [{ name: "Fleur", locale: "fr", type: "Artist name" }],
		music_catalog_artist_channels: [],
	};
	const channel = {
		youtube_id: channelId,
		name: "Blume",
		music_catalog_artists: artist,
	};
	const track = {
		youtube_id: videoId,
		title: "月",
		title_language: "ja",
		title_type: "original",
		alternative_titles: ["Moon", "Old title"],
		alternative_title_entries: [
			{ value: "Moon", language: "en", type: "translation" },
		],
		recording_mbid: recording,
		recording_aliases: {
			recordingMbid: recording,
			aliases: [{ name: "Tsuki", locale: "ja_Latn", type: "Recording name" }],
		},
		music_catalog_song_credits: [
			{
				position: 0,
				credited_name: "Flower",
				channel_id: channelId,
				music_catalog_artists: artist,
			},
		],
	};
	const rows: unknown[] = [
		[track],
		[channel],
		artist,
		[{ ...track, alternative_title_entries_override: [] }],
	];
	const query = {
		select: () => query,
		in: () => query,
		eq: () => query,
		abortSignal: () => query,
		maybeSingle: () => query,
		overrideTypes: async () => ({ data: rows.shift(), error: null }),
	};
	const from = spyOn(supabase, "from").mockReturnValue(query as never);
	try {
		const song = await refreshCatalogTrack(videoId);
		expect(song).toMatchObject({
			titleLanguage: "ja",
			titleType: "original",
			alternativeTitleEntries: [
				{ value: "Moon", language: "en", type: "translation" },
				{ value: "Tsuki", language: "ja-Latn", type: "romanization" },
				{ value: "Old title", type: "alias" },
			],
		});
		const names = {
			artistId: artist.id,
			nameType: "original",
			nameLanguage: "de",
			alternativeNameEntries: [
				{ value: "Flower", type: "translation", language: "en" },
				{ value: "Fleur", type: "alias", language: "fr" },
				{ value: "Blümchen", type: "alias" },
			],
		};
		expect(song?.credits[0]).toMatchObject(names);
		const [profile] = await catalog.lookupCatalogArtists({
			channelIds: [channelId],
			refresh: true,
		});
		expect(profile).toMatchObject(names);
		expect(await catalog.getCatalogArtistById(artist.id)).toMatchObject(names);
		expect(
			(await refreshCatalogTrack(videoId))?.alternativeTitleEntries,
		).toEqual([]);
	} finally {
		from.mockRestore();
	}
});
