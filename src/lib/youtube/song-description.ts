import {
	CATALOG_METADATA_VERSION,
	type CatalogBrowseTarget,
	catalogArtistNeedsEnrichment,
	catalogNeedsEnrichment,
	lookupCatalogArtists,
	lookupCatalogTracks,
} from "@/lib/music/catalog";
import { createCatalogBrowseContributions } from "@/lib/music/catalog-browse";
import type { Song } from "@/lib/music/song";
import {
	applySongEnrichment,
	catalogSongEnrichment,
	type SongEnrichment,
	songArtistChannelIds,
	verifiedCatalogArtistsByChannel,
} from "@/lib/music/song-enrichment";
import { titleNeedsDescription } from "@/lib/utils/description";
import { LruCache } from "@/lib/utils/lru-cache";
import {
	formatTitleParts,
	soundtrackTrackTitle,
	splitDualTitle,
	splitNumberedTrackTitle,
} from "@/lib/utils/title";
import { getYoutubeClient } from "./client-session";
import { getTrackQueueMeta } from "./track-meta";
import { isVideoId } from "./youtube.utils";

/**
 * Background song enrichment for list rows. Video descriptions resolve song
 * titles and artists (see `applySongDescription`), and uploader-video
 * detection keeps a reupload's raw title out of the dual-title parser.
 * Descriptions fetched this session are cached by video id, so a song played
 * after being enriched — or the same song in another playlist — never fetches
 * twice.
 */
const resolved = new LruCache<string, string>(256);
const inFlight = new Map<string, Promise<string | null>>();

/** Fetches one description from the player response's short description. */
async function fetchDescription(videoId: string): Promise<string | null> {
	try {
		const client = await getYoutubeClient();
		const { basic_info: info } = await client.getBasicInfo(videoId);
		return info.short_description?.trim() || null;
	} catch (error) {
		console.warn("[descriptions] could not fetch description:", videoId, error);
		return null;
	}
}

/**
 * A video's description, from the session cache when known. Concurrent
 * requests for the same video share one fetch; failures are not cached, so a
 * later visit retries them.
 */
export function fetchSongDescription(videoId: string): Promise<string | null> {
	const known = resolved.get(videoId);
	if (known !== undefined) return Promise.resolve(known);
	const pending = inFlight.get(videoId);
	if (pending) return pending;
	const promise = fetchDescription(videoId)
		.then((description) => {
			if (description) resolved.set(videoId, description);
			return description;
		})
		.finally(() => inFlight.delete(videoId));
	inFlight.set(videoId, promise);
	return promise;
}

/** Records a description seen during playback or a download, skipping refetches. */
export function rememberSongDescription(videoId: string, description: string) {
	if (description) resolved.set(videoId, description);
}

/**
 * Whether a list row could still be an uploader video: its title reads as an
 * original/translation pair (the raw title and the parsed display differ),
 * and no verdict has been recorded yet. Only those rows are worth checking —
 * the flag changes nothing for any other title.
 */
export function needsUploadCheck(song: Song): boolean {
	if (song.upload !== undefined || !song.title) return false;
	if (splitDualTitle(song.title)) return true;
	return (
		splitDualTitle(formatTitleParts(song.title, "both", true).main) !== null
	);
}

const CONCURRENCY = 2;
const REQUEST_GAP_MS = 250;
const CATALOG_LOOKUP_MS = 1_500;

type DeliverEnrichment = (videoId: string, enrichment: SongEnrichment) => void;

function createEnrichmentQueue(
	load: (videoId: string) => Promise<SongEnrichment | null>,
	deliver: DeliverEnrichment,
) {
	const queued = new Set<string>();
	const active = new Set<string>();
	let workers = 0;
	let cancelled = false;

	async function work() {
		workers++;
		try {
			while (!cancelled) {
				const videoId = queued.values().next().value;
				if (!videoId) return;
				queued.delete(videoId);
				active.add(videoId);
				try {
					const enrichment = await load(videoId);
					if (!cancelled && enrichment) deliver(videoId, enrichment);
				} catch (error) {
					console.warn("[descriptions] could not enrich song:", videoId, error);
				} finally {
					active.delete(videoId);
				}
				// Pace every provider attempt, including empty or failed responses.
				if (!cancelled)
					await new Promise((resolve) => setTimeout(resolve, REQUEST_GAP_MS));
			}
		} finally {
			workers--;
		}
	}

	return {
		add(videoId: string) {
			if (cancelled || active.has(videoId)) return;
			queued.add(videoId);
			while (queued.size > 0 && workers < CONCURRENCY) void work();
		},
		cancel() {
			cancelled = true;
			queued.clear();
		},
	};
}

/** Each provider keeps its own request budget across progressive page loads. */
export function createSongRowEnrichment(deliver: DeliverEnrichment) {
	const controller = new AbortController();
	const requested = new Map<string, SongEnrichment | undefined>();
	const publish: DeliverEnrichment = (videoId, enrichment) => {
		requested.set(videoId, { ...requested.get(videoId), ...enrichment });
		deliver(videoId, enrichment);
	};
	const contributions = createCatalogBrowseContributions((track) => {
		if (!requested.has(track.videoId)) return;
		const patch = catalogSongEnrichment(track);
		if (patch) publish(track.videoId, patch);
	});
	const descriptions = createEnrichmentQueue(async (videoId) => {
		const description = await fetchSongDescription(videoId);
		return description ? { description } : null;
	}, publish);
	const uploads = createEnrichmentQueue(async (videoId) => {
		const meta = await getTrackQueueMeta(videoId);
		return meta ? { upload: !meta.album } : null;
	}, publish);

	async function enrichBatch(batch: Song[], playingId?: string) {
		const signal = AbortSignal.timeout(CATALOG_LOOKUP_MS);
		const [tracks, knownArtists] = await Promise.all([
			lookupCatalogTracks(
				{ videoIds: batch.map(({ id }) => id) },
				signal,
			).catch(() => []),
			lookupCatalogArtists(
				{ channelIds: batch.flatMap(songArtistChannelIds) },
				signal,
			).catch(() => []),
		]);
		const byId = new Map(tracks.map((track) => [track.videoId, track]));
		const verifiedArtists = verifiedCatalogArtistsByChannel(knownArtists);
		const targets: Array<{ video?: CatalogBrowseTarget; channels: string[] }> =
			[];
		for (const original of batch) {
			const track = byId.get(original.id);
			const catalog = catalogSongEnrichment(track);
			const song = catalog ? applySongEnrichment(original, catalog) : original;
			const channels = songArtistChannelIds(song);
			targets.push({
				video: catalogNeedsEnrichment(track) ? { videoId: song.id } : undefined,
				channels,
			});
			if (controller.signal.aborted) continue;
			const linkedArtists = channels.flatMap((id) =>
				verifiedArtists[id] ? [[id, verifiedArtists[id]] as const] : [],
			);
			if (catalog || linkedArtists.length)
				publish(song.id, {
					...catalog,
					...(linkedArtists.length && {
						linkedArtists: Object.fromEntries(linkedArtists),
					}),
				});
			// Playback supplies the current track's description on a catalog miss.
			if (
				song.id !== playingId &&
				song.catalogMetadataVersion !== CATALOG_METADATA_VERSION
			) {
				if (
					song.description &&
					(splitNumberedTrackTitle(song.title) ||
						soundtrackTrackTitle(song.title))
				) {
					if (!resolved.has(song.id))
						rememberSongDescription(song.id, song.description);
					descriptions.add(song.id);
				} else if (
					!song.description &&
					(titleNeedsDescription(song) || resolved.has(song.id))
				) {
					descriptions.add(song.id);
				}
			}
			if (needsUploadCheck(song)) uploads.add(song.id);
		}
		const artists = new Map(
			knownArtists.map((artist) => [artist.channelId, artist]),
		);
		contributions.add(
			targets.flatMap(({ video, channels }) => [
				...(video ? [video] : []),
				...channels.flatMap((channelId) => {
					const artist = artists.get(channelId);
					return catalogArtistNeedsEnrichment(artist) ? [{ channelId }] : [];
				}),
			]),
		);
	}

	return {
		add(songs: Song[], playingId?: string) {
			if (controller.signal.aborted) return;
			const batch: Song[] = [];
			const replay = new Map<string, SongEnrichment>();
			for (const song of songs) {
				if (!isVideoId(song.id)) continue;
				const previous = requested.get(song.id);
				if (previous) replay.set(song.id, previous);
				if (!requested.has(song.id)) {
					requested.set(song.id, undefined);
					batch.push(song);
				}
			}
			for (const [id, enrichment] of replay) deliver(id, enrichment);
			if (batch.length) void enrichBatch(batch, playingId);
		},
		cancel() {
			controller.abort();
			contributions.cancel();
			requested.clear();
			descriptions.cancel();
			uploads.cancel();
		},
	};
}
