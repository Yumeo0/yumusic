import { convertFileSrc } from "@tauri-apps/api/core";
import type { RefObject } from "react";
import {
	type AudioStreamSession,
	attachMediaSource,
	mountBufferedAudio,
} from "./media-buffer";
import { NativeAudioElement } from "./native-audio";

const PREVIEW_START_BUFFER_SECONDS = 3;

export type PlaybackMedia = HTMLVideoElement | NativeAudioElement;

export type DeckSource =
	| { kind: "file"; path: string; duration: number; videoId?: string }
	| {
			kind: "stream";
			duration: number;
			videoId?: string;
			open: (
				signal: AbortSignal,
			) => Promise<(offsetMs: number) => AudioStreamSession>;
	  };

interface MountOptions {
	autoPlay: boolean;
	preview?: boolean;
	previewStart?: number;
	previewEnd?: number;
	volume: () => number;
	onPlaybackError?: (error: unknown) => void;
}

export class PlaybackDeck {
	#mount: { controller: AbortController; ready: boolean } | null = null;
	#preload: { path: string } | null = null;
	#stream: ReturnType<typeof attachMediaSource> | null = null;

	constructor(readonly ref: RefObject<PlaybackMedia | null>) {}

	get ready() {
		return this.#mount?.ready ?? false;
	}

	/** Open the browser's media pipeline while resolving the selected song. */
	preloadStream() {
		const media = this.ref.current;
		if (
			!media ||
			media instanceof NativeAudioElement ||
			this.#mount ||
			media.src ||
			typeof MediaSource === "undefined"
		)
			return;
		const attached = attachMediaSource(media);
		this.#stream = attached;
		return () => {
			if (this.#stream === attached) this.reset();
		};
	}

	/** Prime only an unused browser deck. Never replace playback or a crossfade. */
	preloadFile(path: string) {
		const media = this.ref.current;
		if (
			!media ||
			media instanceof NativeAudioElement ||
			this.#mount ||
			media.src
		)
			return;
		const preload = { path };
		this.#preload = preload;
		media.preload = "auto";
		media.src = convertFileSrc(path);
		return () => {
			// A click may already have claimed the file for playback.
			if (this.#preload === preload) this.reset();
		};
	}

	async play() {
		const media = this.ref.current;
		if (!media) throw new Error("This track is unavailable on this device.");
		try {
			await media.play();
			return true;
		} catch (error) {
			// A browser can leave a playable track paused until a user gesture.
			if (
				error instanceof Error &&
				(error.name === "NotAllowedError" || error.name === "AbortError")
			)
				return false;
			throw error;
		}
	}

	reset(options?: { replacing: boolean }) {
		// mount() can reuse the pending local file on a direct selection.
		if (options?.replacing && this.#preload) return;
		this.#preload = null;
		if (this.#stream) URL.revokeObjectURL(this.#stream.objectUrl);
		this.#stream = null;
		const mount = this.#mount;
		this.#mount = null;
		mount?.controller.abort();
		const media = this.ref.current;
		if (!media) return;
		// Native load() sends stop. A separate pause would undo a completed fade.
		if (!(media instanceof NativeAudioElement)) media.pause();
		if (media.src) {
			if (!(media instanceof NativeAudioElement))
				media.removeAttribute("preload");
			media.removeAttribute("src");
			if (media instanceof NativeAudioElement) media.load(options?.replacing);
			else media.load();
		}
	}

	async mount(source: DeckSource, options: MountOptions) {
		const media = this.ref.current;
		if (!media) throw new Error("This track is unavailable on this device.");
		const reuse =
			source.kind === "file" &&
			this.#preload?.path === source.path &&
			!media.error;
		const attached =
			source.kind === "stream" &&
			!this.#mount &&
			!media.error &&
			this.#stream?.objectUrl === media.src
				? this.#stream
				: undefined;
		if (reuse) this.#preload = null;
		else if (!attached) this.reset();
		const controller = new AbortController();
		const mount = { controller, ready: false };
		this.#mount = mount;
		const { signal } = controller;
		const readiness = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
		const native = media instanceof NativeAudioElement;
		const fail = (error: unknown) => {
			if (this.#mount !== mount || signal.aborted) return;
			if (mount.ready) {
				this.reset();
				options.onPlaybackError?.(error);
			} else {
				controller.abort(error);
			}
		};
		media.addEventListener("error", () => fail(mediaError(media)), { signal });
		media.volume = options.volume();
		try {
			const playImmediately =
				source.kind === "file" &&
				!native &&
				options.autoPlay &&
				!options.previewStart;
			if (source.kind === "file") {
				if (native) {
					await media.mountFile(
						source.path,
						source.duration,
						readiness,
						options.autoPlay,
					);
				} else if (reuse) {
					media.removeAttribute("preload");
				} else {
					media.src = convertFileSrc(source.path);
					media.load();
				}
			} else {
				void source
					.open(signal)
					.then((createSession) => {
						signal.throwIfAborted();
						const stream = {
							signal,
							duration: source.duration,
							autoPlay: options.autoPlay,
							preview: options.preview,
							previewEnd: options.previewEnd,
						};
						this.#stream = null;
						return native
							? media.mountStream(createSession, stream)
							: mountBufferedAudio(media, createSession, stream, attached);
					})
					.catch(fail);
			}
			const ready = waitForPlayable(
				media,
				readiness,
				source.kind === "stream" &&
					(options.preview || options.previewEnd !== undefined)
					? PREVIEW_START_BUFFER_SECONDS
					: 0,
			);
			// Start decoding and opening the audio output together. play() itself
			// waits for playable data, and can reject early on a gesture policy.
			if (playImmediately) await Promise.all([ready, this.play()]);
			else await ready;
			const start = options.previewStart;
			if (start && start < (media.duration || Infinity)) {
				if (native) await media.seek(start);
				else media.currentTime = start;
				await waitForPlayable(media, readiness, 0, start);
			}
			if (options.autoPlay && !native && !playImmediately) {
				media.volume = options.volume();
				await this.play();
			}
			signal.throwIfAborted();
			mount.ready = true;
		} catch (error) {
			if (this.#mount === mount) this.reset();
			throw error;
		}
	}
}

function mediaError(media: PlaybackMedia): Error {
	const error = media.error;
	return new Error(
		error?.message ||
			(error ? `Media error ${error.code}` : "Audio playback failed"),
	);
}

function waitForPlayable(
	media: PlaybackMedia,
	signal: AbortSignal,
	minimumBuffer: number,
	position?: number,
) {
	return new Promise<void>((resolve, reject) => {
		const events =
			position === undefined
				? ["loadeddata", "canplay"]
				: ["loadeddata", "canplay", "seeked", "timeupdate"];
		const poll =
			minimumBuffer > 0 ? setInterval(() => check(), 100) : undefined;
		const finish = (error?: unknown) => {
			clearInterval(poll);
			for (const event of events) media.removeEventListener(event, check);
			signal.removeEventListener("abort", check);
			if (error) reject(error);
			else resolve();
		};
		const check = () => {
			if (signal.aborted) finish(signal.reason);
			else if (media.error) finish(mediaError(media));
			else if (
				media.readyState >= 2 &&
				(position === undefined ||
					(!media.seeking && Math.abs(media.currentTime - position) < 1))
			) {
				if (!minimumBuffer) return finish();
				const ranges = media.buffered;
				const target = Math.min(minimumBuffer, media.duration || Infinity);
				if (ranges.length && ranges.end(0) - ranges.start(0) >= target - 0.1)
					finish();
			}
		};
		for (const event of events) media.addEventListener(event, check);
		signal.addEventListener("abort", check);
		check();
	});
}
