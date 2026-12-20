import { beforeEach, describe, expect, test } from "bun:test";
import {
	LIBRARY_CACHE_KEY,
	PLAYLIST_CACHE_PREFIX,
	preloadPlaylistView,
	pruneStaleCacheVersions,
	readWarmPlaylistView,
	writeCache,
} from "./playlist-cache";

const store = new Map<string, string>();
/** Simulated localStorage quota, in characters (key + value). */
let limit = Number.POSITIVE_INFINITY;

function usedBytes(): number {
	let total = 0;
	for (const [key, value] of store) total += key.length + value.length;
	return total;
}

/** Minimal localStorage stub with an enforced size limit. */
function installLocalStorageStub() {
	store.clear();
	limit = Number.POSITIVE_INFINITY;
	Object.defineProperty(globalThis, "localStorage", {
		configurable: true,
		writable: true,
		value: {
			get length() {
				return store.size;
			},
			key: (index: number) => [...store.keys()][index] ?? null,
			getItem: (key: string) => store.get(key) ?? null,
			removeItem: (key: string) => {
				store.delete(key);
			},
			setItem: (key: string, value: string) => {
				const existing = store.has(key)
					? key.length + (store.get(key)?.length ?? 0)
					: 0;
				if (usedBytes() - existing + key.length + value.length > limit) {
					const error = new Error("QuotaExceededError");
					error.name = "QuotaExceededError";
					throw error;
				}
				store.set(key, value);
			},
		},
	});
}

function seedEntry(key: string, timestamp: number) {
	store.set(key, JSON.stringify({ timestamp, data: {} }));
}

beforeEach(installLocalStorageStub);

test("navigation shares the cached songs with the playlist page without refreshing their age", () => {
	const id = "PLpreload";
	const data = {
		id,
		title: "Downloads",
		subtitle: "",
		thumbnail: null,
		complete: true,
		editable: false,
		songs: [
			{
				id: "local",
				title: "Track",
				artist: "Artist",
				duration: "2:00",
				thumbnail: "",
			},
		],
	};
	store.set(
		PLAYLIST_CACHE_PREFIX + id,
		JSON.stringify({ timestamp: 123, data }),
	);
	const loaded = preloadPlaylistView(id);
	expect(loaded?.data).toEqual(data);
	expect(readWarmPlaylistView(id)?.data).toBe(loaded?.data);
	expect(preloadPlaylistView(id)?.timestamp).toBe(123);
});

test("a missing or malformed playlist cannot be promoted to the warm cache", () => {
	expect(preloadPlaylistView("PLmissing")).toBeNull();
	seedEntry(`${PLAYLIST_CACHE_PREFIX}PLmalformed`, 123);
	expect(preloadPlaylistView("PLmalformed")).toBeNull();
	expect(readWarmPlaylistView("PLmalformed")).toBeNull();
});

describe("writeCache quota recovery", () => {
	test("evicts the oldest playlist cache and stores the new one", () => {
		const targetKey = `${PLAYLIST_CACHE_PREFIX}target`;
		// Measure what one entry of this shape costs, then set the limit so the
		// target can only fit after something is evicted.
		const probeKey = `${PLAYLIST_CACHE_PREFIX}probe`;
		writeCache(probeKey, { payload: "x".repeat(10) });
		const probeBytes = targetKey.length + (store.get(probeKey)?.length ?? 0);
		store.delete(probeKey);

		seedEntry(`${PLAYLIST_CACHE_PREFIX}old`, 1);
		seedEntry(`${PLAYLIST_CACHE_PREFIX}newer`, 2);
		seedEntry(LIBRARY_CACHE_KEY, 0);
		limit = usedBytes() + probeBytes - 1;

		writeCache(targetKey, { payload: "x".repeat(10) });

		expect(store.has(targetKey)).toBe(true);
		expect(store.has(`${PLAYLIST_CACHE_PREFIX}old`)).toBe(false);
		expect(store.has(`${PLAYLIST_CACHE_PREFIX}newer`)).toBe(true);
		// The library cache is small and load-bearing; never evicted.
		expect(store.has(LIBRARY_CACHE_KEY)).toBe(true);
	});

	test("gives up quietly when nothing can be evicted", () => {
		limit = 10;
		writeCache(`${PLAYLIST_CACHE_PREFIX}huge`, { payload: "x".repeat(100) });
		expect(store.has(`${PLAYLIST_CACHE_PREFIX}huge`)).toBe(false);
	});
});

describe("pruneStaleCacheVersions", () => {
	test("drops caches from older versions only", () => {
		seedEntry("yumusic:playlist:v9:abc", 1);
		seedEntry(`${PLAYLIST_CACHE_PREFIX}abc`, 1);
		seedEntry("yumusic:library:v6", 1);
		seedEntry(LIBRARY_CACHE_KEY, 1);
		store.set("yumusic:pinned", "[]");

		pruneStaleCacheVersions();

		expect(store.has("yumusic:playlist:v9:abc")).toBe(false);
		expect(store.has(`${PLAYLIST_CACHE_PREFIX}abc`)).toBe(true);
		expect(store.has("yumusic:library:v6")).toBe(false);
		expect(store.has(LIBRARY_CACHE_KEY)).toBe(true);
		expect(store.has("yumusic:pinned")).toBe(true);
	});
});
