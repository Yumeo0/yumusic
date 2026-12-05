import { LruCache } from "../utils/lru-cache";

export type CatalogActivityStage =
	| "supabase"
	| "youtube"
	| "musicbrainz"
	| "catalog";

type ActiveCatalogSong = {
	videoId: string;
	title?: string;
	stages: CatalogActivityStage[];
};

export type CatalogRetryStage = CatalogActivityStage | "account";

export type CatalogQueuedSong = { videoId: string; title?: string } & (
	| { reason: "account" | "queued" }
	| { reason: "limit"; resumeAt: number }
	| { reason: "retry"; resumeAt: number; stage?: CatalogRetryStage }
);

const titles = new LruCache<string, string>(5_000);
const active = new Map<string, Map<symbol, CatalogActivityStage>>();
let queuedIds = new Set<string>();
const listeners = new Set<() => void>();
let snapshot: { songs: ActiveCatalogSong[]; queue: CatalogQueuedSong[] } = {
	songs: [],
	queue: [],
};

function notifyActivity() {
	for (const listener of listeners) listener();
}

function publishActivity() {
	const songs = [...active].map(([videoId, requests]) => ({
		videoId,
		title: titles.get(videoId),
		stages: [...new Set(requests.values())],
	}));
	snapshot = { ...snapshot, songs };
	notifyActivity();
}

export function setCatalogQueuedSongs(queue: CatalogQueuedSong[] = []) {
	if (!snapshot.queue.length && !queue.length) return;
	queuedIds = new Set(queue.map(({ videoId }) => videoId));
	snapshot = {
		...snapshot,
		queue: queue.map((song) => ({ ...song, title: titles.get(song.videoId) })),
	};
	notifyActivity();
}

export function catalogActivitySnapshot() {
	return snapshot;
}

export function watchCatalogActivity(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function rememberCatalogActivityTitles(
	songs: readonly { id: string; title?: string }[],
) {
	let activeChanged = false;
	let queueChanged = false;
	for (const { id, title } of songs) {
		if (!title || titles.get(id) === title) continue;
		titles.set(id, title);
		if (active.has(id)) activeChanged = true;
		if (queuedIds.has(id)) queueChanged = true;
	}
	if (queueChanged) setCatalogQueuedSongs(snapshot.queue);
	if (activeChanged) publishActivity();
}

export async function trackCatalogActivity<T>(
	ids: readonly string[],
	stage: CatalogActivityStage,
	request: () => PromiseLike<T>,
) {
	if (!ids.length) return await request();
	const videoIds = new Set(ids);
	const token = Symbol();
	for (const id of videoIds) {
		const requests = active.get(id) ?? new Map();
		requests.set(token, stage);
		active.set(id, requests);
	}
	publishActivity();
	try {
		return await request();
	} finally {
		for (const id of videoIds) {
			const requests = active.get(id);
			requests?.delete(token);
			if (!requests?.size) active.delete(id);
		}
		publishActivity();
	}
}
