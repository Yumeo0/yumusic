import { useCallback, useEffect, useSyncExternalStore } from "react";
import { isVideoId } from "../youtube/youtube.utils";
import {
	cachedCatalogTrack,
	lookupCatalogTracks,
	watchCatalogTrack,
} from "./catalog";

const queued = new Set<string>();
let timer: ReturnType<typeof setTimeout> | undefined;

function queueCatalogTrack(id: string) {
	queued.add(id);
	if (timer !== undefined) return;
	timer = setTimeout(() => {
		timer = undefined;
		const videoIds = [...queued];
		queued.clear();
		void lookupCatalogTracks({ videoIds }).catch(() => undefined);
	}, 60);
}

export function useCatalogTrack(id?: string) {
	const subscribe = useCallback(
		(listener: () => void) =>
			id ? watchCatalogTrack(id, listener) : () => undefined,
		[id],
	);
	const snapshot = useCallback(
		() => (id ? cachedCatalogTrack(id) : undefined),
		[id],
	);
	useEffect(() => {
		if (isVideoId(id)) queueCatalogTrack(id);
	}, [id]);
	return useSyncExternalStore(subscribe, snapshot);
}
