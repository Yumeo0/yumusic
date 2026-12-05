import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
	cachedCatalogArtist,
	isCatalogChannelId,
	lookupCatalogArtists,
	watchCatalogArtist,
} from "./catalog";

const queued = new Set<string>();
const observed = new Map<string, number>();
let timer: ReturnType<typeof setTimeout> | undefined;
let refreshTimer: ReturnType<typeof setInterval> | undefined;

function refreshObserved() {
	if (document.visibilityState === "visible") {
		void lookupCatalogArtists({
			channelIds: [...observed.keys()],
			refresh: true,
		}).catch(() => undefined);
	}
}

export function useCatalogArtist(channelId?: string) {
	const id = isCatalogChannelId(channelId) ? channelId : undefined;
	const subscribe = useCallback(
		(listener: () => void) =>
			id ? watchCatalogArtist(id, listener) : () => undefined,
		[id],
	);
	const snapshot = useCallback(
		() => (id ? cachedCatalogArtist(id) : undefined),
		[id],
	);
	useEffect(() => {
		if (!id || typeof document === "undefined") return;
		observed.set(id, (observed.get(id) ?? 0) + 1);
		queued.add(id);
		if (timer === undefined)
			timer = setTimeout(() => {
				timer = undefined;
				const channelIds = [...queued];
				queued.clear();
				void lookupCatalogArtists({ channelIds }).catch(() => undefined);
			}, 60);
		if (refreshTimer === undefined) {
			refreshTimer = setInterval(refreshObserved, 30_000);
			document.addEventListener("visibilitychange", refreshObserved);
		}
		return () => {
			const count = observed.get(id) ?? 0;
			if (count > 1) observed.set(id, count - 1);
			else observed.delete(id);
			if (!observed.size && refreshTimer !== undefined) {
				clearInterval(refreshTimer);
				refreshTimer = undefined;
				document.removeEventListener("visibilitychange", refreshObserved);
			}
		};
	}, [id]);
	return useSyncExternalStore(subscribe, snapshot);
}
