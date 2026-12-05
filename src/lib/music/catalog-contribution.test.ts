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

test("private and unlisted player data stays outside the shared catalog", () => {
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
		const account = spyOn(syncClient, "watchSyncAccount").mockImplementation(
			(onChange) => {
				onChange({ user: { id: "batch-owner" } } as Session);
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
			return new Map(ids.map((id) => [id, "unavailable" as const]));
		});
		const stop = startCatalogBrowseQueue();
		try {
			await loadCatalogVideoIds([...videoIds, videoIds[0]]);
			expect(await collected.promise).toEqual(videoIds);
			expect(bulk).toHaveBeenCalledTimes(1);
			expect(bulk.mock.calls[0]?.[0]).toEqual(videoIds);
			expect(lookup.mock.calls[0]?.[0].videoIds).toEqual(videoIds);
		} finally {
			stop();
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
				aliases: [{ name: "An alias", type: "Artist name" }],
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
		expect(readCatalogVideoSnapshot(payload.videos[0])).toMatchObject({
			videoId,
			metadata: {
				title: "Catalog song",
				recordingMbid: recording,
				credits: [{ name: "Fixture artist", artistMbid, channelId }],
			},
			artists: [
				{ youtubeId: channelId, artistMbid, alternativeNames: ["An alias"] },
			],
			channelChecks: [{ artistMbid, channel: { youtubeId: channelId } }],
		});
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
	const complete = Promise.withResolvers<void>();
	const paused = Promise.withResolvers<void>();
	const stopWatching = watchCatalogActivity(() => {
		if (catalogActivitySnapshot().wait?.reason === "limit") paused.resolve();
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
		complete.resolve();
		return new Map(videoIds.map((id) => [id, "unavailable" as const]));
	});
	let stopCatalogQueue = startCatalogBrowseQueue();
	let unwatchVisible: (() => void) | undefined;
	try {
		queueCatalogBrowseTargets(ids.map((videoId) => ({ videoId })));
		await paused.promise;
		expect(catalogActivitySnapshot().wait).toEqual({
			songCount: 2,
			reason: "limit",
			resumeAt,
		});
		stopCatalogQueue();
		unwatchVisible = watchCatalogBrowseVideo(ids[1]);
		stopCatalogQueue = startCatalogBrowseQueue();
		await complete.promise;
		expect(submitted).toEqual([ids, [ids[1], ids[0]]]);
	} finally {
		stopWatching();
		unwatchVisible?.();
		stopCatalogQueue();
		for (const spy of [watchAccount, matches, cooldown, submit])
			spy.mockRestore();
		if (originalStorage)
			Object.defineProperty(globalThis, "localStorage", originalStorage);
		else Reflect.deleteProperty(globalThis, "localStorage");
		if (!windowDescriptor) Reflect.deleteProperty(globalThis, "window");
	}
});
