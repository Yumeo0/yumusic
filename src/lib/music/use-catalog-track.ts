import {
	useCallback,
	useEffect,
	useMemo,
	useState,
	useSyncExternalStore,
} from "react";
import { isVideoId } from "../youtube/youtube.utils";
import {
	type CatalogTrack,
	cachedCatalogTrack,
	watchCatalogTrack,
} from "./catalog";
import { rememberCatalogActivityTitles } from "./catalog-activity";
import {
	loadCatalogVideoIds,
	prefetchCatalogSongs,
	watchCatalogBrowseVideo,
} from "./catalog-browse";
import { applyCatalogSong } from "./catalog-song";
import type { Song } from "./song";

const observed = new Map<
	string,
	{ count: number; track?: CatalogTrack; unwatchBrowse: () => void }
>();
const queued = new Set<string>();
let timer: ReturnType<typeof setTimeout> | undefined;
let refreshTimer: ReturnType<typeof setInterval> | undefined;
let refreshing = false;

function refreshObserved() {
	if (refreshing || document.visibilityState !== "visible") return;
	refreshing = true;
	void loadCatalogVideoIds([...observed.keys()], { refresh: true }).finally(
		() => {
			refreshing = false;
		},
	);
}

function observeTrack(id: string, listener: () => void) {
	const entry = observed.get(id) ?? {
		count: 0,
		track: cachedCatalogTrack(id),
		unwatchBrowse: watchCatalogBrowseVideo(id),
	};
	const unsubscribe = watchCatalogTrack(id, () => {
		entry.track = cachedCatalogTrack(id);
		listener();
	});
	observed.set(id, entry);
	entry.count++;
	if (entry.count === 1) {
		queued.add(id);
		if (timer === undefined)
			timer = setTimeout(() => {
				timer = undefined;
				const ids = [...queued];
				queued.clear();
				void loadCatalogVideoIds(ids);
			}, 60);
	}
	if (refreshTimer === undefined && typeof document !== "undefined") {
		refreshTimer = setInterval(refreshObserved, 30_000);
		document.addEventListener("visibilitychange", refreshObserved);
		window.addEventListener("focus", refreshObserved);
	}
	return () => {
		unsubscribe();
		entry.count--;
		if (!entry.count) {
			observed.delete(id);
			entry.unwatchBrowse();
		}
		if (!observed.size && refreshTimer !== undefined) {
			clearInterval(refreshTimer);
			refreshTimer = undefined;
			document.removeEventListener("visibilitychange", refreshObserved);
			window.removeEventListener("focus", refreshObserved);
		}
	};
}

export function useCatalogTrack(id?: string, title?: string) {
	useEffect(() => {
		if (isVideoId(id) && title) rememberCatalogActivityTitles([{ id, title }]);
	}, [id, title]);
	const subscribe = useCallback(
		(listener: () => void) =>
			isVideoId(id) ? observeTrack(id, listener) : () => undefined,
		[id],
	);
	const snapshot = useCallback(
		() =>
			id ? (observed.get(id)?.track ?? cachedCatalogTrack(id)) : undefined,
		[id],
	);
	return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function useCatalogSong<S extends Song | null | undefined>(song: S): S {
	const track = useCatalogTrack(song?.id, song?.title);
	return useMemo(
		() => (song ? applyCatalogSong(song, track) : song),
		[song, track],
	);
}

/** Load the catalog index when a playlist operation needs even the offscreen rows. */
export function useCatalogSongs<S extends Song>(
	songs: S[],
	enabled: boolean,
): S[] {
	const [catalog, setCatalog] = useState<ReadonlyMap<string, CatalogTrack>>(
		() => new Map(),
	);
	useEffect(() => {
		const controller = new AbortController();
		void prefetchCatalogSongs(songs, controller.signal);
		return () => controller.abort();
	}, [songs]);
	useEffect(() => {
		if (!enabled || !songs.length) return;
		const controller = new AbortController();
		const { signal } = controller;
		const ids = [...new Set(songs.map(({ id }) => id).filter(isVideoId))];
		const tracks = new Map<string, CatalogTrack>();
		let scheduled = false;
		const update = (id: string) => {
			const track = cachedCatalogTrack(id);
			if (track) tracks.set(id, track);
			else tracks.delete(id);
			if (scheduled) return;
			scheduled = true;
			queueMicrotask(() => {
				scheduled = false;
				if (!signal.aborted) setCatalog(new Map(tracks));
			});
		};
		const subscriptions = ids.map((id) => {
			update(id);
			return watchCatalogTrack(id, () => update(id));
		});
		return () => {
			controller.abort();
			for (const unsubscribe of subscriptions) unsubscribe();
		};
	}, [enabled, songs]);
	return useMemo(
		() =>
			enabled
				? songs.map((song) => applyCatalogSong(song, catalog.get(song.id)))
				: songs,
		[catalog, enabled, songs],
	);
}
