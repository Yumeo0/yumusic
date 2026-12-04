import { convertFileSrc, invoke, isTauri } from "@tauri-apps/api/core";
import type { Song } from "../music/song";
import type { DeckSource } from "../player/playback-deck";
import { IS_MOBILE } from "../utils/tauri";
import { isVideoId } from "../youtube/youtube.utils";

export { WRAPPED_ANALYZER } from "../music/catalog-policy";

const LABELS = ["chorus", "verse", "bridge", "solo", "inst", "start"] as const;
const MAX_DURATION_MS = 480_000;
const MAX_AUDIO_BYTES = 32 * 1024 * 1024;
const SAMPLE_RATE = 44_100;

export type WrappedHighlight = {
	startMs: number;
	endMs: number;
	durationMs: number;
	label: (typeof LABELS)[number];
};

export type SavedWrappedCue = {
	key: string;
	trackId?: string;
	song: Pick<
		Song,
		| "id"
		| "title"
		| "artist"
		| "alternativeTitles"
		| "artists"
		| "thumbnail"
		| "titleMetadata"
		| "classificationOverride"
		| "catalogEditedAt"
	>;
	highlight?: WrappedHighlight;
};

export function isWrappedHighlight(value: unknown): value is WrappedHighlight {
	if (!value || typeof value !== "object") return false;
	const { startMs, endMs, durationMs, label } = value as WrappedHighlight;
	return (
		Number.isInteger(startMs) &&
		Number.isInteger(endMs) &&
		Number.isInteger(durationMs) &&
		startMs >= 0 &&
		durationMs >= 1_000 &&
		(label === "start"
			? startMs === 0 && endMs === durationMs
			: endMs - startMs >= 8_000) &&
		endMs <= durationMs &&
		durationMs <= MAX_DURATION_MS &&
		LABELS.includes(label)
	);
}

export function isSavedWrappedCue(value: unknown): value is SavedWrappedCue {
	if (!value || typeof value !== "object") return false;
	const { key, trackId, song, highlight } = value as SavedWrappedCue;
	return (
		typeof key === "string" &&
		(trackId === undefined || typeof trackId === "string") &&
		!!song &&
		typeof song.id === "string" &&
		isVideoId(song.id) &&
		typeof song.title === "string" &&
		typeof song.artist === "string" &&
		typeof song.thumbnail === "string" &&
		(song.alternativeTitles === undefined ||
			(Array.isArray(song.alternativeTitles) &&
				song.alternativeTitles.every((title) => typeof title === "string"))) &&
		(song.artists === undefined ||
			(Array.isArray(song.artists) &&
				song.artists.every(
					(artist) =>
						artist &&
						typeof artist.name === "string" &&
						(artist.alternativeNames === undefined ||
							(Array.isArray(artist.alternativeNames) &&
								artist.alternativeNames.every(
									(name) => typeof name === "string",
								))),
				))) &&
		(highlight === undefined || isWrappedHighlight(highlight))
	);
}

export function compatibleWrappedHighlight(
	highlight: WrappedHighlight | undefined,
	duration: number,
) {
	if (!highlight) return;
	if (duration > 0 && Math.abs(highlight.durationMs / 1000 - duration) > 3)
		return;
	return highlight;
}

export function wrappedPreviewStart(
	highlight: WrappedHighlight | undefined,
	duration: number,
) {
	return (compatibleWrappedHighlight(highlight, duration)?.startMs ?? 0) / 1000;
}

export async function canAnalyzeWrappedAudio() {
	return (
		isTauri() &&
		!IS_MOBILE &&
		typeof OfflineAudioContext !== "undefined" &&
		(await invoke<boolean>("wrapped_audio_supported").catch(() => false))
	);
}

export async function analyzeWrappedAudio(
	source: DeckSource,
	signal: AbortSignal,
) {
	if (source.duration * 1000 > MAX_DURATION_MS) return;
	const stream =
		source.kind === "stream" ? (await source.open(signal))(0) : undefined;
	const response =
		source.kind === "file"
			? await fetch(convertFileSrc(source.path), { signal })
			: undefined;
	const audio = stream?.audio ?? (response?.ok ? response.body : null);
	if (!audio) return;
	const reader = audio.getReader();
	const cancelRead = () => {
		void reader.cancel().catch(() => undefined);
	};
	signal.addEventListener("abort", cancelRead, { once: true });
	const chunks: Uint8Array<ArrayBuffer>[] = [];
	let bytes = 0;
	try {
		while (true) {
			signal.throwIfAborted();
			const { value, done } = await reader.read();
			if (done) break;
			bytes += value.byteLength;
			if (bytes > MAX_AUDIO_BYTES) return;
			chunks.push(new Uint8Array(value));
		}
	} finally {
		signal.removeEventListener("abort", cancelRead);
		cancelRead();
		reader.releaseLock();
		stream?.dispose();
	}
	signal.throwIfAborted();
	const decoder = new OfflineAudioContext(2, 1, SAMPLE_RATE);
	const pcm = await decoder.decodeAudioData(
		await new Blob(chunks).arrayBuffer(),
	);
	signal.throwIfAborted();
	if (
		pcm.duration * 1000 > MAX_DURATION_MS ||
		pcm.duration < 1 ||
		(source.duration > 0 && Math.abs(source.duration - pcm.duration) > 3)
	)
		return;
	const samples = new DataView(new ArrayBuffer(pcm.length * 4));
	const left = pcm.getChannelData(0);
	const right = pcm.getChannelData(pcm.numberOfChannels > 1 ? 1 : 0);
	const int16 = (sample: number) =>
		Math.max(-32768, Math.min(32767, Math.round(sample * 32768)));
	for (let i = 0; i < pcm.length; i++) {
		samples.setInt16(i * 4, int16(left[i]), true);
		samples.setInt16(i * 4 + 2, int16(right[i]), true);
	}
	const job = crypto.randomUUID();
	const cancelled = Promise.withResolvers<never>();
	const cancelJob = () => {
		cancelled.reject(signal.reason);
		void invoke("cancel_wrapped_audio", { job }).catch(() => undefined);
	};
	signal.addEventListener("abort", cancelJob, { once: true });
	try {
		signal.throwIfAborted();
		const result = await Promise.race([
			invoke<unknown>("analyze_wrapped_audio", samples.buffer, {
				headers: { "x-wrapped-analysis-id": job },
			}),
			cancelled.promise,
		]);
		signal.throwIfAborted();
		return isWrappedHighlight(result) ? result : undefined;
	} finally {
		signal.removeEventListener("abort", cancelJob);
	}
}
