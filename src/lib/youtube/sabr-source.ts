import { SabrStream } from "googlevideo/sabr-stream";
import { buildSabrFormat, EnabledTrackTypes } from "googlevideo/utils";
import { Constants } from "youtubei.js";
import type { Innertube, YT } from "youtubei.js/web";
import {
	type DownloadQuality,
	selectDownloadAudioFormat,
} from "../downloads/download-quality";
import type { AudioStreamSession } from "../player/media-buffer";
import { botguardService } from "./botguard-service";
import { youtubeFetch } from "./youtube-fetch";

const AUDIO_HIGH_WATER_MARK = 256 * 1024;

export async function createSabrAudioSource(
	videoId: string | undefined,
	videoInfo: YT.VideoInfo,
	innertube: Innertube,
	signal: AbortSignal,
	{
		background = false,
		downloadQuality,
	}: { background?: boolean; downloadQuality?: DownloadQuality } = {},
) {
	signal.throwIfAborted();
	const streaming = videoInfo.streaming_data;
	if (!videoId || !streaming) throw new Error("Streaming data is missing");
	const serverAbrStreamingUrl = await innertube.session.player?.decipher(
		streaming.server_abr_streaming_url,
	);
	signal.throwIfAborted();
	if (!serverAbrStreamingUrl) throw new Error("SABR streaming URL is missing");
	const proof = await botguardService.getPlaybackProof(
		videoId,
		signal,
		background,
	);
	signal.throwIfAborted();
	const client = proof.context.client;
	const config = {
		videoId,
		fetchFunction: (async (input, init) => {
			const response = await youtubeFetch(input, init, proof);
			// The proxy returns 500 on a failed connection. SABR only switches
			// hosts on a rejected fetch. Leave 4xx responses to its status handling.
			if (response.status >= 500) {
				void response.body?.cancel().catch(() => undefined);
				throw new Error(`SABR media request failed (HTTP ${response.status})`);
			}
			return response;
		}) as typeof fetch,
		serverAbrStreamingUrl,
		poToken: proof.token,
		videoPlaybackUstreamerConfig:
			videoInfo.player_config?.media_common_config
				.media_ustreamer_request_config?.video_playback_ustreamer_config ?? "",
		clientInfo: {
			osName: client.osName,
			osVersion: client.osVersion,
			clientName: Number.parseInt(
				Constants.CLIENT_NAME_IDS[
					client.clientName as keyof typeof Constants.CLIENT_NAME_IDS
				],
				10,
			),
			clientVersion: client.clientVersion,
		},
		formats: streaming.adaptive_formats.map(buildSabrFormat),
		audioHighWaterMark: AUDIO_HIGH_WATER_MARK,
		videoHighWaterMark: 0,
	};
	return (startTimeMs = 0): AudioStreamSession & { contentLength: number } => {
		const stream = new SabrStream(config);
		try {
			const { audioStream, selectedFormats } = stream.start({
				enabledTrackTypes: EnabledTrackTypes.AUDIO_ONLY,
				audioFormat: downloadQuality
					? (formats) => selectDownloadAudioFormat(formats, downloadQuality)
					: undefined,
				audioPreferences: {},
				isPostLiveDvr: false,
				startTimeMs,
			});
			const format = selectedFormats.audioFormat;
			const mime = format?.mimeType;
			if (!mime) throw new Error("SABR audio format is missing");
			let readThrough = (_milliseconds: number) => false;
			stream.once("trackStateUpdate", ({ audio }) => {
				readThrough = (milliseconds) => {
					const range = audio.bufferedRangeSummary;
					// The segment has to leave the SABR queue before a caller can retain it.
					return (
						!!range &&
						range.startTimeMs + range.durationMs >= milliseconds &&
						audio.streamDesiredSize === AUDIO_HIGH_WATER_MARK
					);
				};
			});
			return {
				audio: audioStream as ReadableStream<Uint8Array>,
				mime,
				durationMs: format.approxDurationMs,
				contentLength: format.contentLength ?? 0,
				readThrough: (milliseconds: number) => readThrough(milliseconds),
				dispose: () => {
					void stream.abort().catch(() => undefined);
				},
			};
		} catch (error) {
			void stream.abort().catch(() => undefined);
			throw error;
		}
	};
}
