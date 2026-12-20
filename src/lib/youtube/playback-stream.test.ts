import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { sleep } from "bun";
import { type Innertube, YTNodes } from "youtubei.js/web";
import { botguardService } from "./botguard-service";
import * as session from "./client-session";
import * as oembed from "./oembed";
import { getPlaybackStream, getSongStream } from "./playback-stream";
import { getSongVersion, getTrackMeta } from "./track-meta";

afterEach(() => mock.restore());

function playerResponse(id: string, playable = true) {
	return {
		success: true,
		status_code: 200,
		data: {
			streamingData: playable
				? {
						serverAbrStreamingUrl: "https://rr1.googlevideo.com/videoplayback",
						adaptiveFormats: [],
					}
				: undefined,
			videoDetails: { videoId: id },
		},
	};
}

function stubPlayback(
	versionId?: string,
	requestTrack = async (id: string) => playerResponse(id),
	queueDelay?: Promise<void>,
) {
	const getUpNext = mock(async (id: string) => {
		if (queueDelay) await queueDelay;
		const video = {
			video_id: id,
			is: (node: unknown) => node === YTNodes.PlaylistPanelVideo,
		};
		const entry = versionId
			? {
					primary: video,
					counterpart: [
						{
							video_id: versionId,
							endpoint: {
								payload: {
									watchEndpointMusicSupportedConfigs: {
										watchEndpointMusicConfig: {
											musicVideoType: "MUSIC_VIDEO_TYPE_ATV",
										},
									},
								},
							},
						},
					],
					is: (node: unknown) => node === YTNodes.PlaylistPanelVideoWrapper,
				}
			: video;
		return { contents: [entry] };
	});
	const execute = mock((_: string, { videoId }: { videoId: string }) =>
		requestTrack(videoId),
	);
	const client = {
		music: { getUpNext },
		actions: { execute },
		session: { player: {} },
	};
	spyOn(session, "getYoutubeClient").mockResolvedValue(
		client as unknown as Innertube,
	);
	const preparePlayback = spyOn(
		botguardService,
		"preparePlayback",
	).mockResolvedValue("test-proof");
	return { getUpNext, execute, preparePlayback };
}

test("music playback requests audio only and uses one player response", async () => {
	const { execute } = stubPlayback();
	const stream = await getSongStream("music");
	expect(stream.playerClient).toBe("YTMUSIC");
	expect(execute).toHaveBeenCalledTimes(1);
	expect(execute.mock.calls[0][1]).toMatchObject({
		client: "YTMUSIC",
		isAudioOnly: true,
		videoId: "music",
		serviceIntegrityDimensions: { poToken: "test-proof" },
	});
});

test("videos outside the Music catalog keep the standard player and the same binding", async () => {
	const { execute, preparePlayback } = stubPlayback();
	execute.mockResolvedValueOnce(playerResponse("clip", false));
	const stream = await getSongStream("clip");
	expect(stream.playerClient).toBe("WEB");
	expect(stream.videoInfo.basic_info.id).toBe("clip");
	expect(preparePlayback).toHaveBeenCalledTimes(1);
	expect(execute).toHaveBeenCalledTimes(2);
	const fallback = execute.mock.calls[1][1];
	expect(fallback).not.toHaveProperty("client");
	expect(fallback).not.toHaveProperty("isAudioOnly");
	expect(fallback).toMatchObject({
		videoId: "clip",
		serviceIntegrityDimensions: { poToken: "test-proof" },
	});
});

test("skipping a track while waiting for Music prevents a fallback request", async () => {
	const controller = new AbortController();
	const { execute } = stubPlayback(undefined, async (id) => {
		controller.abort();
		return playerResponse(id, false);
	});
	await expect(
		getSongStream("skipped", controller.signal),
	).rejects.toHaveProperty("name", "AbortError");
	expect(execute).toHaveBeenCalledTimes(1);
});

test("song-version lookup shares the queue request and finishes while oEmbed is pending", async () => {
	const { getUpNext } = stubPlayback("album-queue");
	const title = Promise.withResolvers<oembed.OembedMetadata>();
	const getTitle = spyOn(oembed, "getOembedMetadata").mockReturnValue(
		title.promise,
	);
	const metadata = getTrackMeta("video-queue");
	expect(await getSongVersion("video-queue")).toMatchObject({
		id: "album-queue",
	});
	expect(getUpNext).toHaveBeenCalledTimes(1);
	expect(getTitle).toHaveBeenCalledTimes(1);
	title.resolve({ title: "Original title", author: null });
	expect(await metadata).toMatchObject({ originalTitle: "Original title" });
});

test("queue metadata uses the shared cleaned title without fetching oEmbed", async () => {
	const { getUpNext } = stubPlayback("album-cached");
	const getTitle = spyOn(oembed, "getOembedMetadata").mockResolvedValue(null);
	const metadata = await getTrackMeta(
		"video-cached",
		Promise.resolve("Cleaned title"),
	);
	expect(metadata).toMatchObject({
		originalTitle: "Cleaned title",
		songVersion: { id: "album-cached" },
	});
	expect(getUpNext).toHaveBeenCalledTimes(1);
	expect(getTitle).not.toHaveBeenCalled();
});

test("a playable album version resolves while the original player request is still pending", async () => {
	const original = Promise.withResolvers<ReturnType<typeof playerResponse>>();
	const { execute } = stubPlayback("album-preferred", (id) =>
		id === "video-preferred"
			? original.promise
			: Promise.resolve(playerResponse(id)),
	);
	try {
		const stream = await getPlaybackStream("video-preferred");
		expect(stream.videoId).toBe("album-preferred");
		expect(stream.songVersion?.id).toBe("album-preferred");
		expect(execute.mock.calls.map(([, request]) => request.videoId)).toEqual([
			"video-preferred",
			"album-preferred",
		]);
	} finally {
		original.resolve(playerResponse("video-preferred"));
	}
});

test("a stalled queue cannot hold a playable selection or switch it later", async () => {
	const queue = Promise.withResolvers<void>();
	const { execute } = stubPlayback("album-late", undefined, queue.promise);
	try {
		const stream = await getPlaybackStream("video-slow-queue");
		expect(stream.videoId).toBe("video-slow-queue");
	} finally {
		queue.resolve();
	}
	// Other consumers still get the metadata when it arrives.
	expect(await getSongVersion("video-slow-queue")).toMatchObject({
		id: "album-late",
	});
	expect(execute).toHaveBeenCalledTimes(1);
});

test("downloads and unavailable originals still wait for the preferred stream", async () => {
	const queue = Promise.withResolvers<void>();
	stubPlayback(
		"album-needed",
		async (id) => playerResponse(id, id !== "video-unavailable"),
		queue.promise,
	);
	const download = getPlaybackStream("video-download", undefined, true);
	const unavailable = getPlaybackStream("video-unavailable");
	await sleep(850);
	queue.resolve();
	expect((await download).videoId).toBe("album-needed");
	expect((await unavailable).videoId).toBe("album-needed");
});

test("a stalled album player cannot hold a playable original", async () => {
	const album = Promise.withResolvers<ReturnType<typeof playerResponse>>();
	stubPlayback("album-slow", (id) =>
		id === "album-slow" ? album.promise : Promise.resolve(playerResponse(id)),
	);
	try {
		const stream = await getPlaybackStream("video-slow-album");
		expect(stream.videoId).toBe("video-slow-album");
	} finally {
		album.resolve(playerResponse("album-slow"));
	}
});

test("skipping during a stalled queue ends the selection immediately", async () => {
	const { getUpNext } = stubPlayback();
	const started = Promise.withResolvers<void>();
	const queue = Promise.withResolvers<void>();
	getUpNext.mockImplementationOnce(async () => {
		started.resolve();
		await queue.promise;
		return { contents: [] };
	});
	const controller = new AbortController();
	const playing = getPlaybackStream("video-skip-queue", controller.signal);
	try {
		await started.promise;
		controller.abort();
		await expect(playing).rejects.toBe(controller.signal.reason);
	} finally {
		queue.resolve();
	}
});

test("an album version without a stream falls back to the original", async () => {
	stubPlayback("album-blocked", async (id) =>
		playerResponse(id, id !== "album-blocked"),
	);
	const stream = await getPlaybackStream("video-fallback");
	expect(stream.videoId).toBe("video-fallback");
	expect(stream.songVersion).toBeUndefined();
});

test("a superseded selection skips the player request when preparation completes", async () => {
	const { execute, preparePlayback } = stubPlayback();
	const preparationStarted = Promise.withResolvers<void>();
	const preparation = Promise.withResolvers<string>();
	preparePlayback.mockImplementation(async () => {
		preparationStarted.resolve();
		return preparation.promise;
	});
	const controller = new AbortController();
	const stream = getSongStream("video-superseded", controller.signal);
	await preparationStarted.promise;
	controller.abort();
	preparation.resolve("test-proof");
	await expect(stream).rejects.toBe(controller.signal.reason);
	expect(execute).not.toHaveBeenCalled();
});
