import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { Session } from "@supabase/supabase-js";
import * as catalog from "@/lib/music/catalog";
import {
	createCatalogBrowseContributions,
	startCatalogBrowseQueue,
} from "@/lib/music/catalog-browse";
import {
	CATALOG_RECORDING_CREDIT_VERSION,
	CATALOG_RECORDING_MATCH_VERSION,
} from "@/lib/music/catalog-policy";
import type { Song } from "@/lib/music/song";
import { applySongEnrichment } from "@/lib/music/song-enrichment";
import { deriveSongTitleMetadata } from "@/lib/music/song-title-metadata";
import * as syncClient from "@/lib/sync/client";
import * as youtubeAccount from "@/lib/sync/youtube-account";
import {
	createSongRowEnrichment,
	needsUploadCheck,
	rememberSongDescription,
} from "./song-description";
import * as trackMeta from "./track-meta";

let watchAccount: ReturnType<
	typeof spyOn<typeof syncClient, "watchSyncAccount">
>;
let stopCatalogQueue: (() => void) | undefined;
beforeEach(() => {
	watchAccount = spyOn(syncClient, "watchSyncAccount").mockReturnValue(
		() => undefined,
	);
});
afterEach(() => {
	stopCatalogQueue ??= startCatalogBrowseQueue();
	stopCatalogQueue();
	stopCatalogQueue = undefined;
	watchAccount.mockRestore();
});

function song(overrides: Partial<Song>): Song {
	return {
		id: "nMEG65kBDDk",
		title: "Some Song",
		artist: "Some Channel",
		thumbnail: "",
		...overrides,
	};
}

describe("needsUploadCheck", () => {
	test("flags dual-shaped titles without a verdict", () => {
		// The reupload case: "Artist - Song" reads as original/translation.
		expect(
			needsUploadCheck(song({ title: "かめりあ - Towards the Horizon" })),
		).toBe(true);
		expect(
			needsUploadCheck(song({ title: "本能スピード - Instinctive Speed" })),
		).toBe(true);
		expect(needsUploadCheck(song({ title: "夜駆け / Night Run" }))).toBe(true);
	});

	test("plain single-language titles don't need a check", () => {
		expect(needsUploadCheck(song({ title: "Lemon" }))).toBe(false);
		expect(needsUploadCheck(song({ title: "Da Tweekaz - Moana" }))).toBe(false);
		expect(needsUploadCheck(song({ title: "" }))).toBe(false);
	});

	test("a recorded verdict skips the check", () => {
		const title = "かめりあ - Towards the Horizon";
		expect(needsUploadCheck(song({ title, upload: true }))).toBe(false);
		expect(needsUploadCheck(song({ title, upload: false }))).toBe(false);
	});
});

test("progressive batches share in-flight work for the same video", async () => {
	const id = "Enrichment1";
	const description = "Background credits";
	const lookup = spyOn(catalog, "lookupCatalogTracks").mockResolvedValue([]);
	rememberSongDescription(id, description);
	const delivered = Promise.withResolvers<void>();
	const updates: unknown[] = [];
	const enrichment = createSongRowEnrichment((videoId, patch) => {
		updates.push([videoId, patch]);
		delivered.resolve();
	});
	try {
		enrichment.add([song({ id, thumbnail: "first" })]);
		enrichment.add([song({ id, thumbnail: "second" })]);
		await delivered.promise;
		await Promise.resolve();
		expect(lookup).toHaveBeenCalledTimes(1);
		expect(updates).toEqual([[id, { description }]]);
		// A later section can introduce another row after the patch was applied.
		enrichment.add([song({ id, thumbnail: "later" })]);
		expect(updates).toEqual([
			[id, { description }],
			[id, { description }],
		]);
		expect(lookup).toHaveBeenCalledTimes(1);
	} finally {
		enrichment.cancel();
		lookup.mockRestore();
	}
});

test("verified titles and ordered credits skip description and upload fallbacks", async () => {
	const id = "Enrichment2";
	const otherId = "Enrichment3";
	const channel = "UC1111111111111111111111";
	const original = song({ id, title: "かめりあ - Towards the Horizon" });
	const title = "本能スピード - Instinctive Speed";
	rememberSongDescription(id, "Title: Outdated Description Title");
	const lookup = spyOn(catalog, "lookupCatalogTracks").mockResolvedValue([
		{
			videoId: id,
			title,
			artistCredit: "Singer, Guest",
			metadataVersion: catalog.CATALOG_METADATA_VERSION,
			upload: false,
			credits: [{ name: "Singer", youtubeId: channel }, { name: "Guest" }],
		},
	]);
	const checkUpload = spyOn(trackMeta, "getTrackQueueMeta").mockResolvedValue(
		null,
	);
	const delivered = Promise.withResolvers<Song>();
	const updates: Song[] = [];
	const enrichment = createSongRowEnrichment((_id, patch) => {
		const enriched = applySongEnrichment(original, patch);
		updates.push(enriched);
		delivered.resolve(enriched);
	});
	try {
		enrichment.add([original, song({ id: otherId })]);
		expect(await delivered.promise).toMatchObject({
			title,
			artist: "Singer, Guest",
			artistId: channel,
			artists: [{ name: "Singer", id: channel }, { name: "Guest" }],
			upload: false,
		});
		await Promise.resolve();
		expect(updates).toHaveLength(1);
		expect(lookup).toHaveBeenCalledWith(
			{ videoIds: [id, otherId] },
			expect.any(AbortSignal),
		);
		expect(checkUpload).not.toHaveBeenCalled();
	} finally {
		enrichment.cancel();
		checkUpload.mockRestore();
		lookup.mockRestore();
	}
});

test("browsing queues uncached plain songs and artist channels after the sync account is ready", async () => {
	const id = "BrowseSong1";
	const known = "BrowseSong2";
	const channel = "UC2222222222222222222222";
	const knownChannel = "UC3333333333333333333333";
	const windowDescriptor = Object.getOwnPropertyDescriptor(
		globalThis,
		"window",
	);
	if (!windowDescriptor)
		Object.defineProperty(globalThis, "window", {
			value: new EventTarget(),
			configurable: true,
		});
	const tracks = spyOn(catalog, "lookupCatalogTracks").mockResolvedValue([
		{
			videoId: known,
			title: "Known song",
			artistCredit: "Known artist",
			metadataVersion: catalog.CATALOG_METADATA_VERSION,
			titleMetadata: {
				...deriveSongTitleMetadata(
					"Known song",
					"Known song",
					"Known artist",
					false,
					180_000,
				),
				recordingCreditVersion: CATALOG_RECORDING_CREDIT_VERSION,
				recordingMatchVersion: CATALOG_RECORDING_MATCH_VERSION,
			},
			recordingCheckedAt: new Date().toISOString(),
			credits: [{ name: "Known artist", youtubeId: knownChannel }],
		},
	]);
	const artists = spyOn(catalog, "lookupCatalogArtists").mockResolvedValue([
		{ channelId: knownChannel, checkedAt: new Date().toISOString() },
	]);
	const ready = Promise.withResolvers<(session: Session | null) => void>();
	watchAccount.mockImplementation((onChange) => {
		ready.resolve(onChange);
		return () => undefined;
	});
	const match = spyOn(youtubeAccount, "matchesYouTubeAccount").mockReturnValue(
		true,
	);
	const complete = Promise.withResolvers<void>();
	const submit = spyOn(
		catalog,
		"contributeCatalogBrowseTarget",
	).mockImplementation(async (target) => {
		if ("channelId" in target) complete.resolve();
		return "unavailable";
	});
	const enrichment = createSongRowEnrichment(() => undefined);
	stopCatalogQueue = startCatalogBrowseQueue();
	try {
		const plain = song({ id, title: "Plain title", artistId: channel });
		enrichment.add([plain, plain, song({ id: known, artistId: knownChannel })]);
		const onChange = await ready.promise;
		expect(submit).not.toHaveBeenCalled();
		onChange({ user: { id: "browse-owner" } } as Session);
		await complete.promise;
		expect(submit.mock.calls.map(([target, owner]) => [target, owner])).toEqual(
			[
				[{ videoId: id }, "browse-owner"],
				[{ channelId: channel }, "browse-owner"],
			],
		);
	} finally {
		enrichment.cancel();
		for (const spy of [tracks, artists, match, submit]) spy.mockRestore();
		if (!windowDescriptor) Reflect.deleteProperty(globalThis, "window");
	}
});

test("catalog jobs resume after a quota pause, navigation and restart", async () => {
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
	watchAccount.mockImplementation((onChange) => {
		onChange({ user: { id: "browse-owner" } } as Session);
		return () => undefined;
	});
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
	const contributions = createCatalogBrowseContributions(() => undefined);
	try {
		stopCatalogQueue = startCatalogBrowseQueue();
		contributions.add(ids.map((videoId) => ({ videoId })));
		await paused.promise;
		contributions.cancel();
		stopCatalogQueue();
		stopCatalogQueue = startCatalogBrowseQueue();
		await complete.promise;
		expect(submitted).toEqual([
			{ videoId: ids[0] },
			{ videoId: ids[0] },
			{ videoId: ids[1] },
		]);
	} finally {
		contributions.cancel();
		for (const spy of [matches, cooldown, submit]) spy.mockRestore();
		if (originalStorage)
			Object.defineProperty(globalThis, "localStorage", originalStorage);
		else Reflect.deleteProperty(globalThis, "localStorage");
		if (!windowDescriptor) Reflect.deleteProperty(globalThis, "window");
	}
});
