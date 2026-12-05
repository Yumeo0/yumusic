import { watchSyncAccount } from "../sync/client";
import { matchesYouTubeAccount } from "../sync/youtube-account";
import { LruCache } from "../utils/lru-cache";
import { isVideoId } from "../youtube/youtube.utils";
import {
	CATALOG_PLAYBACK_RETRY_MS,
	type CatalogBrowseTarget,
	cachedCatalogTrack,
	catalogArtistNeedsEnrichment,
	catalogContributionResumeAt,
	catalogNeedsEnrichment,
	catalogRecordingNeedsEnrichment,
	catalogRecordingSearch,
	contributeCatalogBrowseTarget,
	contributeCatalogVideoSources,
	isCatalogChannelId,
	isCatalogFollowup,
	isPublishedCatalogTrack,
	lookupCatalogArtists,
	lookupCatalogTracks,
	refreshCatalogTrack,
} from "./catalog";
import {
	prefetchRecordingHints,
	recordingLinksBatchSize,
} from "./catalog-recording-links";
import type { Song } from "./song";

const maxPending = 5_000;
const pendingRetryMs = 30_000;
const recentMs = 5 * 60_000;
const observedVideos = new Set<string>();
type QueuedContribution = {
	target: CatalogBrowseTarget;
	attempts: number;
	readyAt: number;
};
type CatalogQueueEntry = { key: string; item: QueuedContribution };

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
		const items: QueuedContribution[] = JSON.parse(
			localStorage.getItem(storageKey(owner)) ?? "[]",
		);
		return items.slice(0, maxPending).flatMap((item) => {
			const target = item?.target;
			const key = target && typeof target === "object" && targetKey(target);
			return key &&
				Number.isSafeInteger(item.attempts) &&
				item.attempts >= 0 &&
				Number.isFinite(item.readyAt)
				? [[key, { ...item, attempts: Math.min(item.attempts, 5) }] as const]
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
	let batchSupported = true;

	function persist() {
		if (!owner) return;
		try {
			if (pending.size)
				localStorage.setItem(
					storageKey(owner),
					JSON.stringify([...pending.values()]),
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
				void drain();
			},
			Math.max(0, at - Date.now()),
		);
	}

	function enqueue(targets: CatalogBrowseTarget[]) {
		let added = false;
		for (const target of targets) {
			const key = targetKey(target);
			if (!key) continue;
			const prior = pending.get(key)?.target;
			const playback = "videoId" in target && target.playback;
			if (prior) {
				if (
					!playback ||
					!("videoId" in prior) ||
					(prior.playback &&
						(!target.recordingHint ||
							prior.recordingHint === target.recordingHint))
				)
					continue;
			} else {
				if (
					!(playback && target.recordingHint) &&
					(recent.get(key) ?? 0) > Date.now()
				)
					continue;
				if (pending.size >= maxPending) {
					if (!("videoId" in target)) continue;
					const oldestBrowse = [...pending].find(
						([, { target: queued }]) =>
							"channelId" in queued || (playback && !queued.playback),
					);
					if (!oldestBrowse) continue;
					pending.delete(oldestBrowse[0]);
				}
			}
			pending.set(key, { target, attempts: 0, readyAt: 0 });
			added = true;
		}
		if (added) persist();
	}

	async function publishReadySources(
		ready: CatalogQueueEntry[],
		submittingOwner: string,
	) {
		const jobs = ready
			.flatMap((job) => {
				const target = job.item.target;
				return "videoId" in target &&
					!target.playback &&
					!isPublishedCatalogTrack(cachedCatalogTrack(target.videoId))
					? [{ ...job, videoId: target.videoId }]
					: [];
			})
			.slice(0, recordingLinksBatchSize);
		if (jobs.length < 2) return false;
		const ids = jobs.map(({ videoId }) => videoId);
		const { signal } = controller;
		const result = await contributeCatalogVideoSources(
			ids,
			submittingOwner,
			signal,
		).catch(() => "pending" as const);
		if (owner !== submittingOwner || signal.aborted || result === "paused")
			return true;
		if (!result) {
			batchSupported = false;
			return false;
		}
		if (result !== "pending")
			await lookupCatalogTracks({ videoIds: ids, refresh: true }, signal).catch(
				() => [],
			);
		if (owner !== submittingOwner || signal.aborted) return true;
		for (const { key, item, videoId } of jobs) {
			if (pending.get(key) !== item) continue;
			const status = result === "pending" ? result : result.get(videoId);
			const track = cachedCatalogTrack(videoId);
			if (
				status === "unavailable" ||
				(track && !catalogNeedsEnrichment(track))
			) {
				pending.delete(key);
				recent.set(key, Date.now() + recentMs);
			} else if (isPublishedCatalogTrack(track)) {
				item.readyAt = 0;
			} else {
				item.readyAt = Date.now() + pendingRetryMs * 2 ** item.attempts;
				item.attempts = Math.min(item.attempts + 1, 5);
			}
		}
		persist();
		return true;
	}

	async function drain() {
		if (draining || !owner || controller.signal.aborted) return;
		draining = true;
		try {
			while (owner && !controller.signal.aborted) {
				if (!pending.size) return;
				const now = Date.now();
				const queue = [...pending].map(([key, item]) => {
					const followup = isCatalogFollowup(item.target);
					const readyAt = Math.max(
						item.readyAt,
						catalogContributionResumeAt(followup),
					);
					return { key, item, followup, readyAt };
				});
				const ready = queue.filter(({ readyAt }) => readyAt <= now);
				const next =
					ready.find(
						({ item: { target } }) => "videoId" in target && target.playback,
					) ??
					ready.find(
						({ item: { target } }) =>
							"videoId" in target &&
							observedVideos.has(target.videoId) &&
							!isPublishedCatalogTrack(cachedCatalogTrack(target.videoId)),
					) ??
					ready.find(
						({ item: { target } }) =>
							"videoId" in target &&
							!isPublishedCatalogTrack(cachedCatalogTrack(target.videoId)),
					) ??
					ready.find(({ followup }) => followup) ??
					ready.find(({ item }) => "videoId" in item.target) ??
					ready[0];
				if (!next) {
					schedule(Math.min(...queue.map(({ readyAt }) => readyAt)));
					return;
				}
				const { key, item: queued } = next;
				const { target } = queued;
				const submittingOwner: string = owner;
				if ("videoId" in target) {
					const prioritized = [
						next,
						...ready.filter((entry) => entry !== next),
					];
					const recordingWork = prioritized.flatMap(({ item: { target } }) => {
						if (!("videoId" in target)) return [];
						const track = cachedCatalogTrack(target.videoId);
						return track?.verifiedAt && catalogRecordingNeedsEnrichment(track)
							? [
									{
										videoId: target.videoId,
										search: catalogRecordingSearch(track),
									},
								]
							: [];
					});
					prefetchRecordingHints(
						recordingWork.map(({ videoId }) => videoId),
						recordingWork.flatMap(({ search }) => search ?? []),
					);
					if (
						batchSupported &&
						!target.playback &&
						!isPublishedCatalogTrack(cachedCatalogTrack(target.videoId)) &&
						(await publishReadySources(prioritized, submittingOwner))
					)
						continue;
				}
				const status = await contributeCatalogBrowseTarget(
					target,
					submittingOwner,
					controller.signal,
				).catch(() => "pending" as const);
				if (
					controller.signal.aborted ||
					owner !== submittingOwner ||
					pending.get(key) !== queued
				)
					continue;
				if (status === "paused") {
					const resumeAt = catalogContributionResumeAt(next.followup);
					const now = Date.now();
					queued.readyAt = resumeAt > now ? resumeAt : now + 1_000;
					persist();
					continue;
				}
				const unfinished =
					status === "pending" ||
					status === "recording_pending" ||
					status === "artist_pending";
				if (unfinished) {
					const foreground =
						"videoId" in target &&
						(target.playback || observedVideos.has(target.videoId));
					const delay =
						foreground && queued.attempts < 2
							? CATALOG_PLAYBACK_RETRY_MS * 2 ** queued.attempts
							: pendingRetryMs *
								2 ** (foreground ? queued.attempts - 2 : queued.attempts);
					queued.readyAt = Date.now() + delay;
					queued.attempts = Math.min(queued.attempts + 1, 5);
				} else {
					pending.delete(key);
					if (status) recent.set(key, Date.now() + recentMs);
				}
				persist();
				if (
					"videoId" in target &&
					(status === "accepted" ||
						status === "cached" ||
						status === "recording_pending" ||
						status === "artist_pending")
				) {
					const track = await refreshCatalogTrack(target.videoId);
					if (!track || controller.signal.aborted || owner !== submittingOwner)
						continue;
					const channels = track.credits
						.filter(({ musicbrainzId }) => !musicbrainzId)
						.map(({ youtubeId }) => youtubeId)
						.filter(isCatalogChannelId)
						.filter(
							(id) =>
								!pending.has(`artist:${id}`) &&
								(recent.get(`artist:${id}`) ?? 0) <= Date.now(),
						);
					if (!channels.length) continue;
					const known = await lookupCatalogArtists(
						{ channelIds: channels },
						controller.signal,
					).catch(() => []);
					if (controller.signal.aborted || owner !== submittingOwner) continue;
					const complete = new Set(
						known
							.filter((artist) => !catalogArtistNeedsEnrichment(artist))
							.map(({ channelId }) => channelId),
					);
					enqueue(
						channels
							.filter((id) => !complete.has(id))
							.map((channelId) => ({ channelId })),
					);
				}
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
				const staged = previousOwner ? [] : [...pending];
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
			for (const { youtubeId, musicbrainzId } of track?.credits ?? []) {
				if (youtubeId && !musicbrainzId) targets.push({ channelId: youtubeId });
			}
		}
		queueCatalogBrowseTargets(targets);
	}
}

export function prefetchCatalogSongs(
	songs: readonly Pick<Song, "id">[],
	signal?: AbortSignal,
) {
	return loadCatalogVideoIds(
		songs.map(({ id }) => id),
		{ signal },
	);
}

export function watchCatalogBrowseVideo(videoId: string) {
	observedVideos.add(videoId);
	return () => observedVideos.delete(videoId);
}
