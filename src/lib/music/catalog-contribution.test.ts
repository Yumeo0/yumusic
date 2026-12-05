import { beforeEach, expect, spyOn, test } from "bun:test";
import { FunctionsHttpError, type Session } from "@supabase/supabase-js";
import * as syncClient from "../sync/client";
import { supabase, type watchSyncAccount } from "../sync/client";
import * as youtubeAccount from "../sync/youtube-account";
import {
	getYouTubeSyncAccount,
	setYouTubeSyncAccount,
} from "../sync/youtube-account";
import * as catalog from "./catalog";
import {
	cachedCatalogTrack,
	catalogContributionResumeAt,
	contributeCatalogBrowseTarget,
	getCatalogTrack,
	refreshCatalogTrack,
	watchCatalogTrack,
} from "./catalog";
import {
	loadCatalogVideoIds,
	prioritizeCatalogVideo,
	queueCatalogBrowseTargets,
	startCatalogBrowseQueue,
	watchCatalogBrowseVideo,
} from "./catalog-browse";
import * as catalogRecordingLinks from "./catalog-recording-links";

beforeEach(() => {
	const prefetch = spyOn(
		catalogRecordingLinks,
		"prefetchRecordingHints",
	).mockImplementation(() => undefined);
	return () => prefetch.mockRestore();
});

test("preloading a collection queues all missing videos together and refreshes the whole batch", async () => {
	const videoIds = ["BatchSong01", "BatchSong02", "BatchSong03"];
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
	const refreshed = Promise.withResolvers<string[]>();
	const lookup = spyOn(catalog, "lookupCatalogTracks").mockImplementation(
		async ({ videoIds = [], refresh }) => {
			if (refresh) refreshed.resolve(videoIds);
			return [];
		},
	);
	const bulk = spyOn(
		catalog,
		"contributeCatalogVideoSources",
	).mockImplementation(
		async (ids) => new Map(ids.map((id) => [id, "unavailable" as const])),
	);
	const stop = startCatalogBrowseQueue();
	try {
		await loadCatalogVideoIds([...videoIds, videoIds[0]]);
		expect(await refreshed.promise).toEqual(videoIds);
		expect(bulk).toHaveBeenCalledTimes(1);
		expect(bulk.mock.calls[0]?.[0]).toEqual(videoIds);
		expect(lookup.mock.calls[0]?.[0].videoIds).toEqual(videoIds);
	} finally {
		stop();
		for (const spy of [account, matches, cooldown, lookup, bulk])
			spy.mockRestore();
		if (windowBefore) Object.defineProperty(globalThis, "window", windowBefore);
		else Reflect.deleteProperty(globalThis, "window");
	}
});

test("playback can publish and refresh a song after the browse quota is exhausted", async () => {
	const videoId = "tLfXkvQ-ZDg";
	const recording = "d885830c-1c4c-47e5-ae8d-457e66764383";
	const owner = "test-catalog-account";
	const email = "test@example.com";
	const windowBefore = Object.getOwnPropertyDescriptor(globalThis, "window");
	const accountBefore = getYouTubeSyncAccount();
	Object.defineProperty(globalThis, "window", {
		configurable: true,
		value: new EventTarget(),
	});
	setYouTubeSyncAccount({ status: "ready", email });
	const time = spyOn(Date, "now").mockReturnValue(Date.now() - 15_000);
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
				if (requests.length === 1)
					return {
						data: null,
						error: new FunctionsHttpError(
							Response.json(
								{ status: "rate_limited", followup: false },
								{ status: 429, headers: { "Retry-After": "1" } },
							),
						),
					};
				return { data: { status: "accepted" }, error: null };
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
		).toBe("paused");
		expect(catalogContributionResumeAt()).toBeGreaterThan(Date.now());
		queueCatalogBrowseTargets([{ videoId }]);
		prioritizeCatalogVideo(videoId);
		expect(await published.promise).toBe(recording);
		expect(requests).toEqual([
			{ videoId, sourceFirst: true },
			{ videoId, playback: true, sourceFirst: true },
		]);
		expect(from).toHaveBeenCalledWith("music_catalog_songs");
		expect((await getCatalogTrack(videoId))?.recording).toBe(recording);
	} finally {
		unsubscribe();
		stopQueue();
		watch.mockRestore();
		from.mockRestore();
		Reflect.deleteProperty(supabase, "functions");
		session.mockRestore();
		time.mockRestore();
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

test("catalog jobs resume after a quota pause and prioritize a newly opened, uncataloged row", async () => {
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
	const submitted: unknown[] = [];
	const submit = spyOn(
		catalog,
		"contributeCatalogBrowseTarget",
	).mockImplementation(async (target) => {
		submitted.push(target);
		if (submitted.length === 1) {
			resumeAt = Date.now() + 10;
			paused.resolve();
			return "paused";
		}
		if (submitted.length === 3) complete.resolve();
		return "unavailable";
	});
	let stopCatalogQueue = startCatalogBrowseQueue();
	let unwatchVisible: (() => void) | undefined;
	try {
		queueCatalogBrowseTargets(ids.map((videoId) => ({ videoId })));
		await paused.promise;
		// Let the queue persist the retry before simulating a restart.
		await Promise.resolve();
		stopCatalogQueue();
		unwatchVisible = watchCatalogBrowseVideo(ids[1]);
		stopCatalogQueue = startCatalogBrowseQueue();
		await complete.promise;
		expect(submitted).toEqual([
			{ videoId: ids[0] },
			{ videoId: ids[1] },
			{ videoId: ids[0] },
		]);
	} finally {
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
