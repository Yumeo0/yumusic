import { watchSyncAccount } from "../sync/client";
import { matchesYouTubeAccount } from "../sync/youtube-account";
import { LruCache } from "../utils/lru-cache";
import { isVideoId } from "../youtube/youtube.utils";
import {
	CATALOG_PLAYBACK_RETRY_MS,
	type CatalogBrowseTarget,
	type CatalogTrack,
	cachedCatalogTrack,
	catalogArtistNeedsEnrichment,
	catalogContributionResumeAt,
	contributeCatalogBrowseTarget,
	getCatalogTrack,
	isCatalogChannelId,
	isCatalogFollowup,
	lookupCatalogArtists,
} from "./catalog";
import { mbid } from "./musicbrainz";

const maxPending = 5_000;
const pendingRetryMs = 30_000;
const recentMs = 5 * 60_000;
type QueuedContribution = {
	target: CatalogBrowseTarget;
	attempts: number;
	readyAt: number;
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

function createCatalogBrowseQueue(onTrack: (track: CatalogTrack) => void) {
	const controller = new AbortController();
	const pending = new Map<string, QueuedContribution>();
	const recent = new LruCache<string, number>(maxPending);
	let unsubscribe: (() => void) | undefined;
	let owner: string | undefined;
	let previousOwner: string | undefined;
	let draining = false;
	let retryTimer: ReturnType<typeof setTimeout> | undefined;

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
				const next =
					queue.find(
						({ readyAt, item: { target } }) =>
							"videoId" in target && target.playback && readyAt <= now,
					) ??
					queue.find(({ readyAt, followup }) => followup && readyAt <= now) ??
					queue.find(
						({ readyAt, item }) => "videoId" in item.target && readyAt <= now,
					) ??
					queue.find(({ readyAt }) => readyAt <= now);
				if (!next) {
					schedule(Math.min(...queue.map(({ readyAt }) => readyAt)));
					return;
				}
				const { key, item: queued } = next;
				const { target } = queued;
				const submittingOwner: string = owner;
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
					const base =
						"videoId" in target && target.playback && queued.attempts < 2
							? CATALOG_PLAYBACK_RETRY_MS
							: pendingRetryMs;
					queued.readyAt = Date.now() + base * 2 ** queued.attempts;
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
					const track = await getCatalogTrack(target.videoId);
					if (!track || controller.signal.aborted || owner !== submittingOwner)
						continue;
					onTrack(track);
					const channels = track.credits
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

const observers = new Set<(track: CatalogTrack) => void>();
let sharedQueue: ReturnType<typeof createCatalogBrowseQueue> | undefined;

function currentQueue() {
	sharedQueue ??= createCatalogBrowseQueue((track) => {
		for (const listener of observers) listener(track);
	});
	return sharedQueue;
}

export function prioritizeCatalogVideo(videoId: string) {
	// The catalog API calls this priority flag "playback".
	currentQueue().add([{ videoId, playback: true }]);
}

export function contributeCatalogRecording(
	videoId: string,
	recordingId: string,
) {
	const recordingHint = mbid(recordingId);
	const track = cachedCatalogTrack(videoId);
	if (!recordingHint || track?.recording || track?.editedAt) return;
	currentQueue().add([{ videoId, playback: true, recordingHint }]);
}

export function startCatalogBrowseQueue() {
	const queue = currentQueue();
	queue.start();
	return () => {
		queue.cancel();
		if (queue === sharedQueue) sharedQueue = undefined;
	};
}

export function createCatalogBrowseContributions(
	onTrack: (track: CatalogTrack) => void,
) {
	let active = true;
	return {
		add(targets: CatalogBrowseTarget[]) {
			if (active) observers.add(onTrack);
			currentQueue().add(targets);
		},
		cancel() {
			active = false;
			observers.delete(onTrack);
		},
	};
}
