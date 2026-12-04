import { watchSyncAccount } from "../sync/client";
import { matchesYouTubeAccount } from "../sync/youtube-account";
import { isVideoId } from "../youtube/youtube.utils";
import {
	type CatalogBrowseTarget,
	type CatalogTrack,
	contributeCatalogBrowseTarget,
	getCatalogTrack,
	isCatalogChannelId,
	lookupCatalogArtists,
	shouldCheckCatalogMatch,
} from "./catalog";

// A large playlist can list thousands of tracks. The server caps work per account,
// and the page only retains a bounded number of outstanding contributions.
const maxPending = 80;

export function createCatalogBrowseContributions(
	onTrack: (track: CatalogTrack) => void,
) {
	const controller = new AbortController();
	const pending = new Map<string, CatalogBrowseTarget>();
	const seen = new Set<string>();
	let unsubscribe: (() => void) | undefined;
	let owner: string | undefined;
	let previousOwner: string | undefined;
	let draining = false;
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
			pending.set(key, target);
		}
	}

	async function drain() {
		if (draining || !owner || controller.signal.aborted) return;
		draining = true;
		try {
			while (owner && !controller.signal.aborted) {
				const next = pending.entries().next().value;
				if (!next) return;
				const [key, target] = next;
				pending.delete(key);
				const submittingOwner: string = owner;
				const status = await contributeCatalogBrowseTarget(
					target,
					submittingOwner,
					controller.signal,
				).catch(() => undefined);
				if (controller.signal.aborted || owner !== submittingOwner) continue;
				if (status === "paused") {
					// The next browse visit can retry when the resolver or its quota recovers.
					pending.clear();
					return;
				}
				if (
					"videoId" in target &&
					(status === "accepted" ||
						status === "cached" ||
						status === "recording_pending")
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
							.filter(
								({ musicbrainzId, checkedAt }) =>
									!!checkedAt &&
									(!!musicbrainzId || !shouldCheckCatalogMatch(checkedAt)),
							)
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
			unsubscribe?.();
			pending.clear();
		},
	};
}
