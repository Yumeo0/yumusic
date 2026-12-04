import { useCallback, useEffect, useSyncExternalStore } from "react";
import { isVideoId } from "../youtube/youtube.utils";
import { catalogEdit, lookupCatalogTracks, watchCatalogEdit } from "./catalog";

const queued = new Set<string>();
let timer: ReturnType<typeof setTimeout> | undefined;

function queueCatalogEdit(id: string) {
	queued.add(id);
	if (timer !== undefined) return;
	timer = setTimeout(() => {
		timer = undefined;
		const videoIds = [...queued];
		queued.clear();
		void lookupCatalogTracks({ videoIds }).catch(() => undefined);
	}, 60);
}

export function useCatalogEdit(id?: string) {
	const subscribe = useCallback(
		(listener: () => void) =>
			id ? watchCatalogEdit(id, listener) : () => undefined,
		[id],
	);
	const snapshot = useCallback(() => (id ? catalogEdit(id) : undefined), [id]);
	useEffect(() => {
		if (isVideoId(id)) queueCatalogEdit(id);
	}, [id]);
	return useSyncExternalStore(subscribe, snapshot);
}
