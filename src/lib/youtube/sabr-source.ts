import { VideoPlaybackAbrRequest } from "googlevideo/protos";
import { SabrStream } from "googlevideo/sabr-stream";
import type { SabrFormat } from "googlevideo/shared-types";
import {
	buildSabrFormat,
	chooseFormat,
	EnabledTrackTypes,
	getNextFallbackUrl,
} from "googlevideo/utils";
import { Constants } from "youtubei.js";
import type { Innertube, YT } from "youtubei.js/web";
import {
	type DownloadQuality,
	selectDownloadAudioFormat,
} from "../downloads/download-quality";
import type { AudioStreamSession } from "../player/media-buffer";
import { botguardService, type PlaybackProof } from "./botguard-service";
import type { PlayerClient } from "./playback-stream";
import { youtubeFetch } from "./youtube-fetch";

const AUDIO_HIGH_WATER_MARK = 256 * 1024;
const HOST_COOLDOWN_MS = 5 * 60 * 1000;
const failedUntil = new Map<string, number>();

function compatibleFallback(formats: SabrFormat[], preferred: SabrFormat) {
	if (preferred.audioQuality !== "AUDIO_QUALITY_HIGH") return;
	// The decoder and download container are set before SABR replies. Only
	// negotiate bitrate, never a different codec, language or mix.
	return chooseFormat(
		formats.filter(
			(f) =>
				f.mimeType === preferred.mimeType &&
				f.audioTrackId === preferred.audioTrackId &&
				f.language === preferred.language &&
				f.xtags === preferred.xtags &&
				f.numChannels === preferred.numChannels &&
				f.isDrc === preferred.isDrc &&
				f.isVb === preferred.isVb,
		),
		undefined,
		{ isAudio: true, quality: "medium" },
	);
}

function mediaHosts(url: URL): [URL, URL?] {
	const fallback = getNextFallbackUrl(url);
	if (
		!fallback ||
		fallback.hostname === url.hostname ||
		!fallback.hostname.endsWith(".googlevideo.com")
	)
		return [url];
	// Remember only host names. Every song must supply its own signed URLs.
	const now = Date.now();
	for (const [host, until] of failedUntil) {
		if (until <= now) failedUntil.delete(host);
	}
	if (
		url.searchParams.get("rn") === "0" &&
		failedUntil.has(url.hostname) &&
		!failedUntil.has(fallback.hostname)
	)
		return [fallback, url];
	return [url, fallback];
}

async function fetchMedia(
	stream: SabrStream,
	init: RequestInit | undefined,
	proof: PlaybackProof,
) {
	const [first, backup] = mediaHosts(stream.streamingURL);
	let response = await youtubeFetch(first, init, proof, !!backup);
	if (backup && response.headers.has("X-Proxy-Connect-Error")) {
		// The proxy never established a connection, so the protobuf body
		// hasn't been sent. Keep the same request number and playback proof.
		init?.signal?.throwIfAborted();
		response = await youtubeFetch(backup, init, proof);
		if (response.ok) {
			failedUntil.set(first.hostname, Date.now() + HOST_COOLDOWN_MS);
			failedUntil.delete(backup.hostname);
		}
		stream.setStreamingURL(backup);
	} else {
		if (response.ok) failedUntil.delete(first.hostname);
		if (first !== stream.streamingURL) stream.setStreamingURL(first);
	}
	// SABR switches hosts on a rejected fetch. Leave HTTP 4xx responses
	// and server-directed backoffs to its normal status handling.
	if (response.status >= 500) {
		void response.body?.cancel().catch(() => undefined);
		throw new Error(`SABR media request failed (HTTP ${response.status})`);
	}
	return response;
}

export async function createSabrAudioSource(
	videoId: string | undefined,
	videoInfo: YT.VideoInfo,
	innertube: Innertube,
	signal: AbortSignal,
	{
		background = false,
		downloadQuality,
		playerClient = "WEB",
	}: {
		background?: boolean;
		downloadQuality?: DownloadQuality;
		playerClient?: PlayerClient;
	} = {},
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
	// SABR must use the same client as the player request for this stream.
	const identity =
		playerClient === "YTMUSIC"
			? {
					clientName: Constants.CLIENTS.YTMUSIC.NAME,
					clientVersion: Constants.CLIENTS.YTMUSIC.VERSION,
				}
			: client;
	const config = {
		videoId,
		serverAbrStreamingUrl,
		poToken: proof.token,
		videoPlaybackUstreamerConfig:
			videoInfo.player_config?.media_common_config
				.media_ustreamer_request_config?.video_playback_ustreamer_config ?? "",
		clientInfo: {
			osName: client.osName,
			osVersion: client.osVersion,
			clientName: Number(
				Constants.CLIENT_NAME_IDS[
					identity.clientName as keyof typeof Constants.CLIENT_NAME_IDS
				],
			),
			clientVersion: identity.clientVersion,
		},
		formats: streaming.adaptive_formats.map(buildSabrFormat),
		audioHighWaterMark: AUDIO_HIGH_WATER_MARK,
		videoHighWaterMark: 0,
	};
	const preferred = downloadQuality
		? selectDownloadAudioFormat(config.formats, downloadQuality)
		: chooseFormat(config.formats, undefined, { isAudio: true });
	if (!preferred?.mimeType) throw new Error("SABR audio format is missing");
	const mime = preferred.mimeType;
	const fallback = compatibleFallback(config.formats, preferred);
	let negotiated: SabrFormat | undefined;
	return (startTimeMs = 0): AudioStreamSession & { contentLength: number } => {
		const initial = negotiated ?? preferred;
		let selected = negotiated;
		const stream = new SabrStream({
			...config,
			fetchFunction: ((_input, init) => {
				// /player can advertise high quality that SABR rejects with
				// sabr.no_audio_selected. Offer both in the first request, then
				// keep the server's choice for all subsequent segments and seeks.
				if (
					fallback &&
					selected !== initial &&
					init?.body instanceof Uint8Array
				) {
					const request = VideoPlaybackAbrRequest.decode(init.body);
					request.selectedAudioFormatIds = selected
						? [selected]
						: [initial, fallback];
					init = {
						...init,
						body: VideoPlaybackAbrRequest.encode(request).finish() as BodyInit,
					};
				}
				return fetchMedia(stream, init, proof);
			}) as typeof fetch,
		});
		try {
			if (fallback && !selected) {
				stream.once("formatInitialization", ({ formatId }) => {
					selected = formatId?.itag === fallback.itag ? fallback : initial;
					negotiated = selected;
				});
			}
			const { audioStream } = stream.start({
				enabledTrackTypes: EnabledTrackTypes.AUDIO_ONLY,
				audioFormat: initial,
				isPostLiveDvr: false,
				startTimeMs,
			});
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
				durationMs: initial.approxDurationMs,
				get contentLength() {
					return (selected ?? initial).contentLength ?? 0;
				},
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
