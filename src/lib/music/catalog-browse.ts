import { watchSyncAccount } from "../sync/client";
import { matchesYouTubeAccount } from "../sync/youtube-account";
import { LruCache } from "../utils/lru-cache";
import { isVideoId } from "../youtube/youtube.utils";
import {
	CATALOG_PLAYBACK_RETRY_MS,
	type CatalogBrowseTarget,
	cachedCatalogTrack,
	catalogContributionResumeAt,
	catalogNeedsEnrichment,
	contributeCatalogBrowseTarget,
	contributeCatalogVideoSources,
	isCatalogChannelId,
	lookupCatalogTracks,
} from "./catalog";
import {
	type CatalogQueuedSong,
	type CatalogRetryStage,
	rememberCatalogActivityTitles,
	setCatalogQueuedSongs,
} from "./catalog-activity";
import { CATALOG_SUBMISSION_BATCH_SIZE } from "./catalog-policy";
import { catalogMusicBrainzResumeAt } from "./catalog-recording-links";
import type { Song } from "./song";

const maxPending = 5_000;
const pendingRetryMs = 30_000;
const recentMs = 5 * 60_000;
// Let jobs deferred by the old provider requests try the new client path now.
const queueVersion = 4;
const observedVideos = new Set<string>();
type QueuedContribution = {
	target: CatalogBrowseTarget;
	attempts: number;
	readyAt: number;
	retryStage?: CatalogRetryStage;
};

function targetKey(target: CatalogBrowseTarget) {
	if ("videoId" in target && isVideoId(target.videoId))
		return `video:${target.videoId}`;
	if ("channelId" in target && isCatalogChannelId(target.channelId))
		return `artist:${target.channelId}`;
}

function storageKey(owner: string) {
	return `yumusic:catalog-browse:${owner}`;
}

function restoreQueue(owner: string) {
	try {
		const items: (QueuedContribution & { queueVersion?: number })[] =
			JSON.parse(localStorage.getItem(storageKey(owner)) ?? "[]");
		return items.slice(0, maxPending).flatMap((item) => {
			const target = item?.target;
			const key = target && typeof target === "object" && targetKey(target);
			return key &&
				Number.isSafeInteger(item.attempts) &&
				item.attempts >= 0 &&
				Number.isFinite(item.readyAt)
				? [
						[
							key,
							{
								target,
								attempts:
									item.queueVersion === queueVersion
										? Math.min(item.attempts, 5)
										: 0,
								readyAt: item.queueVersion === queueVersion ? item.readyAt : 0,
							},
						] as const,
					]
				: [];
		});
	} catch {
		return [];
	}
}

function createCatalogBrowseQueue() {
	const controller = new AbortController();
	const pending = new Map<string, QueuedContribution>();
	const recent = new LruCache<string, number>(maxPending);
	let unsubscribe: (() => void) | undefined;
	let owner: string | undefined;
	let previousOwner: string | undefined;
	let draining = false;
	let retryTimer: ReturnType<typeof setTimeout> | undefined;

	function publishQueue() {
		const now = Date.now();
		const pausedUntil = catalogContributionResumeAt();
		const songs: CatalogQueuedSong[] = [];
		for (const { target, readyAt, retryStage } of pending.values()) {
			if (!("videoId" in target)) continue;
			const { videoId } = target;
			if (!owner) songs.push({ videoId, reason: "account" });
			else if (pausedUntil > now && pausedUntil >= readyAt)
				songs.push({ videoId, reason: "limit", resumeAt: pausedUntil });
			else if (readyAt > now)
				songs.push({
					videoId,
					reason: "retry",
					resumeAt: readyAt,
					stage: retryStage,
				});
			else songs.push({ videoId, reason: "queued" });
		}
		setCatalogQueuedSongs(songs);
	}

	function persist() {
		if (!owner) return;
		try {
			if (pending.size)
				localStorage.setItem(
					storageKey(owner),
					JSON.stringify(
						[...pending.values()].map(({ target, attempts, readyAt }) => ({
							target,
							attempts,
							readyAt,
							queueVersion,
						})),
					),
				);
			else localStorage.removeItem(storageKey(owner));
		} catch {
			// The queue can keep running in memory if storage is unavailable.
		}
	}

	function schedule(at: number) {
		if (retryTimer !== undefined) clearTimeout(retryTimer);
		retryTimer = setTimeout(
			() => {
				retryTimer = undefined;
				publishQueue();
				void drain();
			},
			Math.max(0, at - Date.now()),
		);
	}

	function enqueue(targets: CatalogBrowseTarget[]) {
		let added = false;
		// Each priority can scan forward once per batch. These live iterators
		// skip evicted entries and see songs promoted to playback priority.
		const channels = pending.entries();
		const browse = pending.entries();
		for (const target of targets) {
			const key = targetKey(target);
			if (!key) continue;
			const prior = pending.get(key)?.target;
			const playback = "videoId" in target && target.playback;
			if (prior) {
				if (!playback || !("videoId" in prior) || prior.playback) continue;
			} else {
				if ((recent.get(key) ?? 0) > Date.now()) continue;
				if (pending.size >= maxPending) {
					if (!("videoId" in target)) continue;
					for (const [id, { target: queued }] of playback ? browse : channels) {
						if ("channelId" in queued || (playback && !queued.playback)) {
							pending.delete(id);
							break;
						}
					}
					if (pending.size >= maxPending) continue;
				}
			}
			pending.set(key, { target, attempts: 0, readyAt: 0 });
			added = true;
		}
		if (added) {
			persist();
			publishQueue();
		}
	}

	function retryLater(item: QueuedContribution, stage?: CatalogRetryStage) {
		const now = Date.now();
		const providerResumeAt =
			stage === "musicbrainz" ? catalogMusicBrainzResumeAt() : 0;
		item.retryStage = stage;
		if (providerResumeAt > now) {
			item.readyAt = providerResumeAt;
			return;
		}
		const { target, attempts } = item;
		const foreground =
			"videoId" in target &&
			(target.playback || observedVideos.has(target.videoId));
		const delay =
			foreground && attempts < 2
				? CATALOG_PLAYBACK_RETRY_MS * 2 ** attempts
				: pendingRetryMs * 2 ** (foreground ? attempts - 2 : attempts);
		item.readyAt = now + delay;
		item.attempts = Math.min(attempts + 1, 5);
	}

	async function drain() {
		if (draining || !owner || controller.signal.aborted) return;
		draining = true;
		try {
			while (pending.size && owner && !controller.signal.aborted) {
				const now = Date.now();
				const pausedUntil = catalogContributionResumeAt();
				const ready = [];
				let earliest = Infinity;
				for (const [key, item] of pending) {
					const readyAt = Math.max(item.readyAt, pausedUntil);
					if (readyAt <= now) ready.push({ key, item });
					else earliest = Math.min(earliest, readyAt);
				}
				const next =
					ready.find(
						({ item: { target } }) => "videoId" in target && target.playback,
					) ??
					ready.find(
						({ item: { target } }) =>
							"videoId" in target && observedVideos.has(target.videoId),
					) ??
					ready.find(({ item: { target } }) => "videoId" in target) ??
					ready[0];
				if (!next) {
					schedule(earliest);
					return;
				}
				const { target } = next.item;
				const track =
					"videoId" in target ? cachedCatalogTrack(target.videoId) : undefined;
				if (track && !catalogNeedsEnrichment(track)) {
					// A restored queue can contain many already completed songs.
					// Remove them together, leaving paused and retrying jobs alone.
					for (const { key, item } of ready) {
						if (
							key === next.key ||
							("videoId" in item.target &&
								!catalogNeedsEnrichment(
									cachedCatalogTrack(item.target.videoId),
								))
						)
							pending.delete(key);
					}
					persist();
					publishQueue();
					continue;
				}
				const submittingOwner: string = owner;
				const { signal } = controller;
				const videos = [];
				if ("videoId" in target && !target.playback) {
					videos.push({ ...next, videoId: target.videoId });
					for (const job of ready) {
						if (videos.length >= CATALOG_SUBMISSION_BATCH_SIZE) break;
						const candidate = job.item.target;
						if (
							job !== next &&
							"videoId" in candidate &&
							!candidate.playback &&
							catalogNeedsEnrichment(cachedCatalogTrack(candidate.videoId))
						)
							videos.push({ ...job, videoId: candidate.videoId });
					}
				}
				const batched = videos.length > 1;
				const result = await (batched
					? contributeCatalogVideoSources(
							videos.map(({ videoId }) => videoId),
							submittingOwner,
							signal,
						)
					: contributeCatalogBrowseTarget(target, submittingOwner, signal)
				).catch(() => "pending" as const);
				if (owner !== submittingOwner || signal.aborted) continue;
				const completed = batched ? videos : [next];
				for (const job of completed) {
					const { key, item } = job;
					if (pending.get(key) !== item) continue;
					const status =
						result instanceof Map
							? "videoId" in item.target
								? result.get(item.target.videoId)
								: undefined
							: result;
					if (status === "paused") {
						const now = Date.now();
						const retryAt = catalogContributionResumeAt();
						item.readyAt = retryAt > now ? retryAt : now + 1_000;
						item.retryStage = "catalog";
					} else if (typeof status === "object") {
						retryLater(item, status.retry);
					} else if (!status || status === "pending") {
						retryLater(item);
					} else {
						pending.delete(key);
						recent.set(key, Date.now() + recentMs);
					}
				}
				persist();
				publishQueue();
			}
		} finally {
			draining = false;
		}
	}

	function start() {
		if (typeof window === "undefined" || controller.signal.aborted) return;
		unsubscribe ??= watchSyncAccount((session) => {
			const nextOwner =
				session && matchesYouTubeAccount(session.user)
					? session.user.id
					: undefined;
			if (owner !== nextOwner) {
				const staged =
					!previousOwner || previousOwner === nextOwner ? [...pending] : [];
				pending.clear();
				recent.clear();
				owner = nextOwner;
				if (owner) {
					for (const [key, item] of restoreQueue(owner)) pending.set(key, item);
					for (const [key, item] of staged) {
						if (pending.size >= maxPending) break;
						if (!pending.has(key)) pending.set(key, item);
					}
					previousOwner = owner;
					persist();
				}
				publishQueue();
			}
			void drain();
		});
	}

	return {
		start,
		add(targets: CatalogBrowseTarget[]) {
			if (typeof window === "undefined" || controller.signal.aborted) return;
			enqueue(targets);
			start();
			void drain();
		},
		cancel() {
			controller.abort();
			if (retryTimer !== undefined) clearTimeout(retryTimer);
			unsubscribe?.();
			pending.clear();
			setCatalogQueuedSongs();
		},
	};
}

let sharedQueue: ReturnType<typeof createCatalogBrowseQueue> | undefined;

function currentQueue() {
	sharedQueue ??= createCatalogBrowseQueue();
	return sharedQueue;
}

export function prioritizeCatalogVideo(videoId: string) {
	// The catalog API calls this priority flag "playback".
	if (catalogNeedsEnrichment(cachedCatalogTrack(videoId)))
		currentQueue().add([{ videoId, playback: true }]);
}

export function startCatalogBrowseQueue() {
	const queue = currentQueue();
	queue.start();
	return () => {
		queue.cancel();
		if (queue === sharedQueue) sharedQueue = undefined;
	};
}

export function queueCatalogBrowseTargets(targets: CatalogBrowseTarget[]) {
	if (targets.length) currentQueue().add(targets);
}

export async function loadCatalogVideoIds(
	ids: readonly string[],
	{ refresh, signal }: { refresh?: boolean; signal?: AbortSignal } = {},
) {
	const videoIds = [...new Set(ids.filter(isVideoId))];
	for (
		let start = 0;
		start < videoIds.length && !signal?.aborted;
		start += 240
	) {
		const batch = videoIds.slice(start, start + 240);
		const tracks = await lookupCatalogTracks(
			{ videoIds: batch, refresh },
			signal,
		).catch(() => []);
		if (signal?.aborted) return;
		const byId = new Map(tracks.map((track) => [track.videoId, track]));
		const targets: CatalogBrowseTarget[] = [];
		for (const videoId of batch) {
			const track = byId.get(videoId) ?? cachedCatalogTrack(videoId);
			if (catalogNeedsEnrichment(track)) targets.push({ videoId });
		}
		queueCatalogBrowseTargets(targets);
	}
}

export function prefetchCatalogSongs(
	songs: readonly (Pick<Song, "id"> & Partial<Pick<Song, "title">>)[],
	signal?: AbortSignal,
) {
	rememberCatalogActivityTitles(songs);
	return loadCatalogVideoIds(
		songs.map(({ id }) => id),
		{ signal },
	);
}

export function watchCatalogBrowseVideo(videoId: string) {
	observedVideos.add(videoId);
	return () => observedVideos.delete(videoId);
}
