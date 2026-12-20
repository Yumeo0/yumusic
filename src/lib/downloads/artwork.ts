import { invoke } from "@tauri-apps/api/core";
import { getPinnedPlaylists } from "@/lib/stores/pinned";
import {
	readLibraryCache,
	readPlaylistView,
} from "@/lib/stores/playlist-cache";
import { getSettings } from "@/lib/stores/settings";
import { hiResThumb } from "@/lib/utils/utils";
import { canonicalPlaylistId } from "@/lib/youtube/playlist-id";

type Thumbnail = string | null | undefined;

/** Covers are best effort. A missing image must never turn a playable download into an error. */
export async function saveArtwork(
	covers: Iterable<Thumbnail>,
	reconcile = false,
) {
	const urls = new Set<string>();
	for (const url of covers) {
		if (url?.startsWith("https://")) urls.add(hiResThumb(url));
	}
	if (!urls.size && !reconcile) return;
	try {
		await invoke("download_artwork", { urls: [...urls], reconcile });
	} catch (error) {
		console.warn("[downloads] could not save artwork:", error);
	}
}

/** Include both the library and detail images, which can differ for a custom cover. */
export function playlistCovers(ids: Set<string>) {
	if (!ids.size) return [];
	return [...(readLibraryCache()?.data ?? []), ...getPinnedPlaylists()]
		.filter((item) => ids.has(canonicalPlaylistId(item.id)))
		.map((item) => item.thumbnail);
}

/** Backfill downloads from earlier releases, including stale but usable playlist snapshots. */
export function reconcileArtwork(
	entries: ReadonlyMap<string, { thumbnail: Thumbnail }>,
) {
	const ids = new Set(
		getSettings().downloadedPlaylists.map(canonicalPlaylistId),
	);
	const covers: Thumbnail[] = playlistCovers(ids);
	for (const id of ids) {
		const view = readPlaylistView(id)?.data;
		if (!view) continue;
		covers.push(view.thumbnail);
		for (const song of view.songs) {
			if (entries.has(song.id)) covers.push(song.thumbnail);
		}
	}
	for (const entry of entries.values()) covers.push(entry.thumbnail);
	return saveArtwork(covers, true);
}
