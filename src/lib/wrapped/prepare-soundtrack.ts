import { convertFileSrc } from "@tauri-apps/api/core";
import type { Song } from "../music/song";
import type { DeckSource } from "../player/playback-deck";
import { prepareTrackSource } from "../player/track-source";
import { type SavedWrappedCue, wrappedPreviewStart } from "./highlights";
import { resolveWrappedCue } from "./soundtrack";
import type { WrappedCue } from "./story";

type PreparedSong = {
	song: Song;
	source: DeckSource;
	trackId?: string;
	startAt?: number;
};
export type PreparedWrappedSoundtrack = ReadonlyMap<
	string,
	PreparedSong | Promise<PreparedSong | null> | null
>;

const STARTUP_BUFFER_MS = 4_000;
const STARTUP_TIMEOUT_MS = 12_000;

type RetainedAudio = { source: DeckSource; complete: Promise<void> };

async function retainAudio(
	source: DeckSource,
	signal: AbortSignal,
): Promise<RetainedAudio> {
	const create =
		source.kind === "stream" ? await source.open(signal) : undefined;
	const stream = create?.(0);
	const file =
		source.kind === "file"
			? await fetch(convertFileSrc(source.path), { signal })
			: undefined;
	const audio = stream?.audio ?? file?.body;
	if (!audio || file?.ok === false) throw new Error("Audio data is missing");
	const chunks: Uint8Array[] = [];
	const ready = Promise.withResolvers<void>();
	let updated = Promise.withResolvers<void>();
	let finished = false;
	let failure: { reason: unknown } | undefined;
	const reader = audio.getReader();
	const cancel = () => {
		void reader.cancel().catch(() => undefined);
	};
	signal.addEventListener("abort", cancel, { once: true });
	const complete = (async () => {
		try {
			while (!signal.aborted) {
				const { value, done } = await reader.read();
				if (done) break;
				if (value.byteLength) {
					chunks.push(value);
					updated.resolve();
					updated = Promise.withResolvers<void>();
				}
				if (stream?.readThrough?.(STARTUP_BUFFER_MS)) ready.resolve();
			}
			signal.throwIfAborted();
			if (!chunks.length) throw new Error("Audio data is empty");
			ready.resolve();
		} catch (error) {
			failure = { reason: error };
			ready.reject(error);
		} finally {
			finished = true;
			updated.resolve();
			signal.removeEventListener("abort", cancel);
			cancel();
			reader.releaseLock();
			stream?.dispose();
		}
	})();
	const webmFile = source.kind === "file" && /\.webm$/i.test(source.path);
	const mime =
		stream?.mime ??
		(webmFile || file?.headers.get("content-type")?.includes("webm")
			? 'audio/webm; codecs="opus"'
			: 'audio/mp4; codecs="mp4a.40.2"');
	const retained: DeckSource = {
		kind: "stream",
		duration: source.duration,
		open: async (playbackSignal) => {
			playbackSignal.throwIfAborted();
			return (offset) => {
				if (offset > 0 && create) return create(offset);
				let index = 0;
				let cancelled = false;
				const stopped = Promise.withResolvers<void>();
				return {
					mime,
					audio: new ReadableStream<Uint8Array>({
						async pull(controller) {
							while (!finished && !cancelled && index === chunks.length)
								await Promise.race([updated.promise, stopped.promise]);
							if (cancelled) return;
							if (index < chunks.length) controller.enqueue(chunks[index++]);
							else if (failure) controller.error(failure.reason);
							else controller.close();
						},
						cancel() {
							cancelled = true;
							stopped.resolve();
						},
					}),
					dispose: () => undefined,
				};
			};
		},
	};
	await ready.promise;
	return { source: retained, complete };
}

export function startWrappedSoundtrack(
	soundtrack: (WrappedCue | undefined)[],
	signal: AbortSignal,
	clips: SavedWrappedCue[],
) {
	const cues = [...new Set(soundtrack.filter((cue) => cue !== undefined))];
	const known = new Map<string, Song | null>();
	const byCue = new Map(clips.map((clip) => [clip.key, clip]));
	const highlights = new Map(
		clips.map(({ song, highlight }) => [song.id, highlight]),
	);
	const retained = new Map<string, Promise<PreparedSong | undefined>>();
	const downloads = new Set<Promise<void>>();
	const pending = new Map(
		cues.map((cue) => [cue.key, Promise.withResolvers<PreparedSong | null>()]),
	);
	const prepared = new Map<
		string,
		PreparedSong | Promise<PreparedSong | null> | null
	>([...pending].map(([key, result]) => [key, result.promise]));
	const ready = Promise.all(
		cues.slice(0, 2).map((cue) => pending.get(cue.key)?.promise),
	);
	const retainSong = (song: Song) => {
		const pending = retained.get(song.id);
		if (pending) return pending;
		const startup = new AbortController();
		const attempt = AbortSignal.any([signal, startup.signal]);
		const timer = setTimeout(
			() =>
				startup.abort(
					new DOMException("Audio startup timed out", "TimeoutError"),
				),
			STARTUP_TIMEOUT_MS,
		);
		const request = prepareTrackSource(
			song,
			{
				intent: "prepare",
				signal: attempt,
				background: true,
				preferKnownVideo: highlights.has(song.id),
			},
			async (source) => {
				const videoId = source.videoId ?? song.id;
				const startAt = wrappedPreviewStart(
					source.videoId ? highlights.get(source.videoId) : undefined,
					source.duration,
				);
				if (startAt && source.kind === "file")
					return {
						audio: { source, complete: Promise.resolve() },
						videoId,
						startAt,
					};
				return { audio: await retainAudio(source, attempt), videoId, startAt };
			},
		)
			.then(
				({ track, prepared: { audio, videoId, startAt } }) => {
					downloads.add(audio.complete);
					return {
						song: { ...track.song, id: videoId },
						source: audio.source,
						startAt,
					};
				},
				() => undefined,
			)
			// Once the first audio is ready, the Wrapped session owns the download.
			.finally(() => clearTimeout(timer));
		retained.set(song.id, request);
		return request;
	};
	const complete = Promise.all(
		Array.from({ length: Math.min(cues.length, 2) }, async () => {
			for (let cue = cues.shift(); cue && !signal.aborted; cue = cues.shift()) {
				const lookup = AbortSignal.any([signal, AbortSignal.timeout(18_000)]);
				const result = await resolveWrappedCue(
					cue,
					known,
					lookup,
					retainSong,
					byCue.get(cue.key),
				).catch(() => undefined);
				const song = result ?? null;
				prepared.set(cue.key, song);
				pending.get(cue.key)?.resolve(song);
			}
		}),
	)
		.finally(() => {
			for (const result of pending.values()) result.resolve(null);
		})
		.then(() => Promise.all(downloads));
	return { prepared, ready, complete };
}
