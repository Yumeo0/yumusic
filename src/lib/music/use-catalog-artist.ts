import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
	cachedCatalogArtist,
	isCatalogChannelId,
	lookupCatalogArtists,
	watchCatalogArtist,
} from "./catalog";

const queued = new Set<string>();
let timer: ReturnType<typeof setTimeout> | undefined;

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
		if (!id) return;
		queued.add(id);
		if (timer !== undefined) return;
		timer = setTimeout(() => {
			timer = undefined;
			const channelIds = [...queued];
			queued.clear();
			void lookupCatalogArtists({ channelIds }).catch(() => undefined);
		}, 60);
	}, [id]);
	return useSyncExternalStore(subscribe, snapshot);
}
