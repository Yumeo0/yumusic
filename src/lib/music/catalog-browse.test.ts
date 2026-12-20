import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import type { Session } from "@supabase/supabase-js";
import * as syncClient from "../sync/client";
import * as youtubeAccount from "../sync/youtube-account";
import * as catalog from "./catalog";
import { catalogActivitySnapshot } from "./catalog-activity";
import {
	queueCatalogBrowseTargets,
	startCatalogBrowseQueue,
	watchCatalogBrowseVideo,
} from "./catalog-browse";
import { CATALOG_SUBMISSION_BATCH_SIZE } from "./catalog-policy";

const video = (i: number) => ({ videoId: `Song${String(i).padStart(7, "0")}` });
const queueIds = () =>
	catalogActivitySnapshot().queue.map(({ videoId }) => videoId);
const setItem = mock(() => undefined);
let connect: () => void;
let cleanup: () => void;

beforeEach(() => {
	const previous = ["window", "localStorage"].map(
		(key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
	);
	setItem.mockClear();
	Object.defineProperties(globalThis, {
		window: { configurable: true, value: new EventTarget() },
		localStorage: {
			configurable: true,
			value: { getItem: () => null, setItem, removeItem: () => undefined },
		},
	});
	const account = spyOn(syncClient, "watchSyncAccount").mockImplementation(
		(receive) => {
			connect = () => receive({ user: { id: "owner" } } as Session);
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
	const stop = startCatalogBrowseQueue();
	cleanup = () => {
		stop();
		for (const spy of [account, matches, cooldown]) spy.mockRestore();
		for (const [key, descriptor] of previous) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor);
			else Reflect.deleteProperty(globalThis, key);
		}
	};
});

afterEach(() => cleanup());

test("full queues evict channels for songs and the oldest browse entries for playback", () => {
	const songs = Array.from({ length: 4998 }, (_, i) => video(i));
	queueCatalogBrowseTargets([
		songs[0],
		{ channelId: "UC0123456789012345678901" },
		...songs.slice(1),
		{ channelId: "UC0123456789012345678902" },
	]);
	queueCatalogBrowseTargets([
		video(5000),
		{ ...video(5001), playback: true },
		{ ...songs[1], playback: true },
		video(5002),
		video(5003),
		{ ...video(5004), playback: true },
	]);
	expect(queueIds()).toEqual(
		[
			songs[1],
			...songs.slice(3),
			video(5000),
			video(5001),
			video(5002),
			video(5004),
		].map(({ videoId }) => videoId),
	);
});

test("sign-in clears completed songs together and keeps visible work first", () => {
	const songs = Array.from({ length: 30 }, (_, i) => video(i));
	const remaining = songs
		.filter((_, i) => i % 3 === 1)
		.map(({ videoId }) => videoId);
	const cache = spyOn(catalog, "cachedCatalogTrack").mockImplementation(
		(videoId) =>
			remaining.includes(videoId)
				? undefined
				: {
						videoId,
						credits: [],
						title: "Complete",
						artistCredit: "Artist",
						editedAt: "2026-01-01",
					},
	);
	const submit = spyOn(
		catalog,
		"contributeCatalogVideoSources",
	).mockResolvedValue(new Map());
	const unwatchCompleted = watchCatalogBrowseVideo(songs[0].videoId);
	const unwatch = watchCatalogBrowseVideo(remaining[5]);
	try {
		queueCatalogBrowseTargets(songs);
		connect();
		expect(queueIds()).toEqual(remaining);
		expect(setItem).toHaveBeenCalledTimes(2);
		expect(submit.mock.calls[0]?.[0]).toEqual([
			remaining[5],
			...remaining.slice(0, CATALOG_SUBMISSION_BATCH_SIZE - 1),
		]);
	} finally {
		unwatchCompleted();
		unwatch();
		cache.mockRestore();
		submit.mockRestore();
	}
});
