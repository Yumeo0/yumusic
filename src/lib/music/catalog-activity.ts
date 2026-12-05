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

export type CatalogQueueWait = { songCount: number } & (
	| { reason: "account"; resumeAt?: never }
	| { reason: "limit" | "retry"; resumeAt: number }
);

const titles = new LruCache<string, string>(5_000);
const active = new Map<string, Map<symbol, CatalogActivityStage>>();
const listeners = new Set<() => void>();
let snapshot: { songs: ActiveCatalogSong[]; wait?: CatalogQueueWait } = {
	songs: [],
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

export function setCatalogQueueWait(wait?: CatalogQueueWait) {
	if (
		snapshot.wait?.reason === wait?.reason &&
		snapshot.wait?.songCount === wait?.songCount &&
		snapshot.wait?.resumeAt === wait?.resumeAt
	)
		return;
	snapshot = { ...snapshot, wait };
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
	let changed = false;
	for (const { id, title } of songs) {
		if (!title || titles.get(id) === title) continue;
		titles.set(id, title);
		if (active.has(id)) changed = true;
	}
	if (changed) publishActivity();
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
