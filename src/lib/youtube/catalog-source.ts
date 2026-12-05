import type { Innertube } from "youtubei.js/web";
import type {
	SourceDetails,
	YouTubeSourceFilter,
} from "../music/catalog-resolver";
import { channelIdPattern } from "../music/catalog-submission";
import { LruCache } from "../utils/lru-cache";
import { getYoutubeClient } from "./client-session";

type PlayerInfo = Awaited<ReturnType<Innertube["getBasicInfo"]>>;
const videoSources = new LruCache<
	string,
	{ source: SourceDetails; expiresAt: number }
>(512);
const inFlight = new Map<string, Promise<SourceDetails | null>>();

function artistHandle(url?: string | null) {
	if (!url) return;
	const handle =
		/(?:^|youtube\.com\/)(@[\p{L}\p{M}\p{N}_.-]+)(?:$|[/?#])/u.exec(url)?.[1];
	return handle;
}

export function rememberCatalogYouTubeVideo({
	basic_info: info,
	playability_status,
}: Pick<PlayerInfo, "basic_info" | "playability_status">) {
	if (
		!info.id ||
		info.is_private === true ||
		info.is_unlisted !== false ||
		info.is_live ||
		info.is_upcoming ||
		info.is_post_live_dvr ||
		playability_status?.status !== "OK" ||
		!info.title
	)
		return;
	const source: SourceDetails = {
		id: info.id,
		status: { privacyStatus: "public" },
		snippet: {
			title: info.title,
			description: info.short_description,
			channelId: info.channel_id ?? info.channel?.id,
			channelTitle: info.author ?? info.channel?.name,
			customUrl: artistHandle(info.channel?.url),
		},
		contentDetails: { duration: `PT${info.duration ?? 0}S` },
	};
	videoSources.set(source.id, { source, expiresAt: Date.now() + 10 * 60_000 });
	return source;
}

export function getCatalogYouTubeVideo(
	videoId: string,
): Promise<SourceDetails | null> {
	const known = videoSources.get(videoId);
	if (known && known.expiresAt > Date.now())
		return Promise.resolve(known.source);
	const pending = inFlight.get(videoId);
	if (pending) return pending;
	const request = getYoutubeClient()
		.then(async (client) => {
			const video = await client.getBasicInfo(videoId);
			const { basic_info, playability_status } = video;
			if (
				basic_info.is_private ||
				basic_info.is_unlisted ||
				basic_info.is_live ||
				basic_info.is_upcoming ||
				basic_info.is_post_live_dvr ||
				playability_status?.status === "LOGIN_REQUIRED" ||
				playability_status?.status === "UNPLAYABLE"
			)
				return null;
			const source =
				basic_info.id === videoId && rememberCatalogYouTubeVideo(video);
			if (!source)
				throw new Error("YouTube did not confirm the public video metadata");
			return source;
		})
		.finally(() => inFlight.delete(videoId));
	inFlight.set(videoId, request);
	return request;
}

export async function getCatalogYouTubeChannel(
	value: string,
	filter: YouTubeSourceFilter = "id",
): Promise<SourceDetails | undefined> {
	const client = await getYoutubeClient();
	let id = value;
	if (filter !== "id") {
		const path =
			filter === "forHandle"
				? `@${encodeURIComponent(value.replace(/^@/, ""))}`
				: `user/${encodeURIComponent(value)}`;
		const link = await client.resolveURL(`https://www.youtube.com/${path}`);
		id = link.payload.browseId;
	}
	if (!channelIdPattern.test(id)) return;
	const channel = await client.getChannel(id).catch(() => undefined);
	const metadata = channel?.metadata;
	if (metadata?.external_id && metadata.external_id !== id) return;
	const title =
		metadata?.title || (await client.music.getArtist(id)).header?.title?.text;
	if (!title) return;
	return {
		id,
		status: { privacyStatus: "public" },
		snippet: { title, customUrl: artistHandle(metadata?.vanity_channel_url) },
	};
}
