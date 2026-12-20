import { type Innertube, Utils, YT } from "youtubei.js/web";
import { botguardService } from "./botguard-service";
import { ensurePlayer, getYoutubeClient } from "./client-session";
import type { SongVersion } from "./song-version";
import { getSongVersion } from "./track-meta";

export type PlayerClient = "YTMUSIC" | "WEB";

// Start the grace period only once the original can be streamed.
const SONG_VERSION_GRACE_MS = 750;

interface PlaybackStream {
	videoId: string;
	playerClient: PlayerClient;
	videoInfo: YT.VideoInfo;
	innertube: Innertube;
	poToken: string;
	songVersion?: SongVersion;
}

export async function getSongStream(
	videoId: string,
	signal?: AbortSignal,
	background = false,
): Promise<PlaybackStream> {
	signal?.throwIfAborted();
	const client = await getYoutubeClient();
	signal?.throwIfAborted();

	// Both /player and SABR need tokens bound to this video's ID. The native
	// minter also supplies the visitor context used to attest the request.
	const [poToken] = await Promise.all([
		botguardService.preparePlayback(client, videoId, signal, background),
		ensurePlayer(client),
	]);
	signal?.throwIfAborted();

	const request = {
		videoId,
		contentCheckOk: true,
		racyCheckOk: true,
		playbackContext: {
			contentPlaybackContext: {
				signatureTimestamp: client.session.player?.signature_timestamp,
			},
		},
		serviceIntegrityDimensions: {
			poToken,
		},
	};
	// Use the music player's audio-only delivery for songs. Videos outside
	// the Music catalog can still be playable through the regular web player.
	let playerResponse = await client.actions.execute("/player", {
		...request,
		client: "YTMUSIC",
		isAudioOnly: true,
	});
	signal?.throwIfAborted();
	const data = playerResponse.data.playerResponse ?? playerResponse.data;
	const music = !!data.streamingData?.serverAbrStreamingUrl;
	if (!music) {
		playerResponse = await client.actions.execute("/player", request);
		signal?.throwIfAborted();
	}

	const cpn = Utils.generateRandomString(16);
	const info = new YT.VideoInfo([playerResponse], client.actions, cpn);

	return {
		videoId,
		videoInfo: info,
		innertube: client,
		poToken,
		playerClient: music ? "YTMUSIC" : "WEB",
	};
}

/**
 * Stream session for a track, preferring its song version: when YouTube Music
 * pairs a music video with an album track, the track is that song, so
 * playback and downloads prefer that stream. Fetch the original in parallel.
 * Once it is playable, a slow queue or counterpart request should not block
 * listening. Downloads can wait for the preferred version.
 */
export async function getPlaybackStream(
	videoId: string,
	signal?: AbortSignal,
	background = false,
): Promise<PlaybackStream> {
	signal?.throwIfAborted();
	const version = getSongVersion(videoId);
	const controller = new AbortController();
	const selection = signal
		? AbortSignal.any([signal, controller.signal])
		: controller.signal;
	const skipVersion = Promise.withResolvers<null>();
	const stopWaiting = () => skipVersion.resolve(null);
	selection.addEventListener("abort", stopWaiting, { once: true });
	let timer: ReturnType<typeof setTimeout> | undefined;
	let pending = "Up Next";
	const fallback = getSongStream(videoId, selection, background).then(
		(value) => {
			const { basic_info, streaming_data } = value.videoInfo;
			if (
				!background &&
				!selection.aborted &&
				basic_info.id &&
				!basic_info.is_live &&
				!basic_info.is_post_live_dvr &&
				streaming_data?.server_abr_streaming_url
			) {
				timer = setTimeout(() => {
					console.warn(
						`[player] Still waiting for ${pending}, using the original stream`,
					);
					stopWaiting();
				}, SONG_VERSION_GRACE_MS);
			}
			return { value };
		},
		(error: unknown) => ({ error }),
	);
	try {
		const songVersion = await Promise.race([version, skipVersion.promise]);
		signal?.throwIfAborted();
		if (songVersion && songVersion.id !== videoId) {
			try {
				pending = "the album stream";
				const result = await Promise.race([
					getSongStream(songVersion.id, selection, background),
					skipVersion.promise,
				]);
				signal?.throwIfAborted();
				if (result?.videoInfo.streaming_data) return { ...result, songVersion };
				if (result)
					console.warn(
						"[YuMusic] song version has no stream, playing the original video",
					);
			} catch (error) {
				signal?.throwIfAborted();
				console.warn(
					"[YuMusic] song version unavailable, playing the original video:",
					error,
				);
			}
		}
		const original = await fallback;
		signal?.throwIfAborted();
		if ("error" in original) throw original.error;
		return original.value;
	} finally {
		clearTimeout(timer);
		controller.abort();
	}
}
