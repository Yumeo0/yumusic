import { watchSyncAccount } from "../sync/client";
import { matchesYouTubeAccount } from "../sync/youtube-account";
import { isVideoId } from "../youtube/youtube.utils";
import {
	type CatalogBrowseTarget,
	type CatalogTrack,
	catalogArtistNeedsEnrichment,
	catalogContributionResumeAt,
	contributeCatalogBrowseTarget,
	getCatalogTrack,
	isCatalogChannelId,
	isCatalogFollowup,
	lookupCatalogArtists,
} from "./catalog";

// A large playlist can list thousands of tracks. The server caps work per account,
// and the page only retains a bounded number of outstanding contributions.
const maxPending = 80;
const pendingRetryMs = 30_000;
type QueuedContribution = {
	target: CatalogBrowseTarget;
	attempts: number;
	readyAt: number;
};

export function createCatalogBrowseContributions(
	onTrack: (track: CatalogTrack) => void,
) {
	const controller = new AbortController();
	const pending = new Map<string, QueuedContribution>();
	const seen = new Set<string>();
	let unsubscribe: (() => void) | undefined;
	let owner: string | undefined;
	let previousOwner: string | undefined;
	let draining = false;
	let retryTimer: ReturnType<typeof setTimeout> | undefined;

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
		for (const target of targets) {
			if (pending.size >= maxPending) break;
			const key =
				"videoId" in target
					? isVideoId(target.videoId) && `video:${target.videoId}`
					: isCatalogChannelId(target.channelId) &&
						`artist:${target.channelId}`;
			if (!key || seen.has(key)) continue;
			seen.add(key);
			pending.set(key, { target, attempts: 0, readyAt: 0 });
		}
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
					queue.find(({ readyAt, followup }) => followup && readyAt <= now) ??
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
				).catch(() => undefined);
				if (controller.signal.aborted || owner !== submittingOwner) continue;
				if (status === "paused") {
					const resumeAt = catalogContributionResumeAt();
					const now = Date.now();
					queued.readyAt = resumeAt > now ? resumeAt : now + 1_000;
					continue;
				}
				const unfinished =
					status === "pending" ||
					status === "recording_pending" ||
					status === "artist_pending";
				if (unfinished && queued.attempts < 2) {
					queued.attempts++;
					queued.readyAt = Date.now() + pendingRetryMs;
				} else {
					pending.delete(key);
				}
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
						.filter((id) => !seen.has(`artist:${id}`));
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

	return {
		add(targets: CatalogBrowseTarget[]) {
			if (typeof window === "undefined" || controller.signal.aborted) return;
			enqueue(targets);
			if (!pending.size) return;
			unsubscribe ??= watchSyncAccount((session) => {
				owner =
					session && matchesYouTubeAccount(session.user)
						? session.user.id
						: undefined;
				if (previousOwner && owner !== previousOwner) {
					pending.clear();
					seen.clear();
				}
				previousOwner = owner;
				void drain();
			});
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
