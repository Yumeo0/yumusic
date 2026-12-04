import { expect, jest, mock, spyOn, test } from "bun:test";
import {
	NATIVE_AUDIO_EVENT,
	NativeAudioElement,
	type NativeAudioEvent,
} from "../player/native-audio";
import { PlaybackDeck } from "../player/playback-deck";
import * as trackSource from "../player/track-source";
import { startWrappedSoundtrack } from "./prepare-soundtrack";
import { WrappedPreviewPlayer } from "./preview-player";
import type { WrappedCue } from "./story";

function mediaElement() {
	return Object.assign(new EventTarget(), {
		src: "",
		paused: true,
		ended: false,
		currentTime: 0,
		volume: 0,
		async play() {
			this.paused = false;
			this.ended = false;
		},
		pause() {
			this.paused = true;
		},
	});
}

function cue(key: string, videoId: string): WrappedCue {
	return {
		key,
		tracks: [
			{
				id: key,
				label: key,
				credit: "Artist",
				videoId,
				count: 1,
				titleFromYouTube: false,
				timedListens: 0,
				first: 0,
				last: 0,
			},
		],
	};
}

function preparedSong(id: string, title: string) {
	return {
		song: { id, title, artist: "Artist", thumbnail: "" },
		source: { kind: "file", path: title, duration: 180 } as const,
	};
}

test("the opening preview waits for its deck, then fades from silence at the current volume", async () => {
	const selected = cue("Opening", "CaTiiF16iEs");
	const media = mediaElement();
	const mounted = Promise.withResolvers<void>();
	const ready = Promise.withResolvers<void>();
	const playing = Promise.withResolvers<void>();
	const blocked = Promise.withResolvers<void>();
	const mount = spyOn(PlaybackDeck.prototype, "mount").mockReturnValue(
		mounted.promise,
	);
	const play = spyOn(media, "play").mockImplementationOnce(async () => {
		throw new DOMException("Playback requires a gesture", "NotAllowedError");
	});
	const originalFrame = globalThis.requestAnimationFrame;
	const originalCancel = globalThis.cancelAnimationFrame;
	let frame: FrameRequestCallback | undefined;
	globalThis.requestAnimationFrame = (callback) => {
		frame = callback;
		return 1;
	};
	globalThis.cancelAnimationFrame = () => {
		frame = undefined;
	};
	const player = new WrappedPreviewPlayer(
		[media as unknown as HTMLVideoElement],
		0.6,
		({ status }) => {
			if (status === "ready") ready.resolve();
			if (status === "blocked") blocked.resolve();
			if (status === "playing") playing.resolve();
		},
		new Map([[selected.key, preparedSong("CaTiiF16iEs", "Opener")]]),
		[],
		selected.key,
	);
	const selection = {
		cue: selected,
		position: 0,
		playing: false,
		background: false,
	};
	try {
		player.select(selection);
		await Promise.resolve();
		expect(mount).toHaveBeenCalledTimes(1);
		expect(play).not.toHaveBeenCalled();
		mounted.resolve();
		await ready.promise;
		expect(play).not.toHaveBeenCalled();

		player.select({ ...selection, playing: true });
		await blocked.promise;
		expect(media.volume).toBe(0);
		player.play();
		await playing.promise;
		expect(media.volume).toBe(0);
		frame?.(0);
		frame?.(325);
		expect(media.volume).toBeCloseTo(0.3);
		player.setVolume(0);
		expect(media.volume).toBe(0);
		player.setVolume(0.8);
		expect(media.volume).toBeCloseTo(0.4);
		frame?.(650);
		expect(media.volume).toBe(0.8);
	} finally {
		player.dispose();
		mount.mockRestore();
		globalThis.requestAnimationFrame = originalFrame;
		globalThis.cancelAnimationFrame = originalCancel;
	}
});

test("an opening preview that never becomes playable reports unavailable", async () => {
	jest.useFakeTimers();
	const selected = cue("Opening", "CaTiiF16iEs");
	const source = Promise.withResolvers<null>();
	const unavailable = Promise.withResolvers<void>();
	const media = mediaElement();
	const play = spyOn(media, "play");
	const player = new WrappedPreviewPlayer(
		[media as unknown as HTMLVideoElement],
		0.6,
		({ status }) => {
			if (status === "unavailable") unavailable.resolve();
		},
		new Map([[selected.key, source.promise]]),
		[],
		selected.key,
	);
	try {
		player.select({
			cue: selected,
			position: 0,
			playing: false,
			background: false,
		});
		jest.advanceTimersByTime(15_000);
		await unavailable.promise;
		source.resolve(null);
		expect(play).not.toHaveBeenCalled();
	} finally {
		player.dispose();
		jest.useRealTimers();
	}
});

test("the last audible artist preview stays on through a slow or unavailable replacement", async () => {
	jest.useFakeTimers();
	const first = cue("Artist 5", "CaTiiF16iEs");
	const next = cue("Artist 4", "H6fSsLmIhW4");
	const pending = Promise.withResolvers<null>();
	const started = Promise.withResolvers<void>();
	const media = [mediaElement(), mediaElement()];
	const mount = spyOn(PlaybackDeck.prototype, "mount").mockResolvedValue(
		undefined,
	);
	let reported: string | undefined;
	const player = new WrappedPreviewPlayer(
		media as unknown as HTMLVideoElement[],
		0.5,
		({ status, cueKey }) => {
			reported = status === "playing" ? cueKey : undefined;
			if (reported === first.key) started.resolve();
		},
		new Map<string, ReturnType<typeof preparedSong> | Promise<null>>([
			[first.key, preparedSong("CaTiiF16iEs", "Artist 5 song")],
			[next.key, pending.promise],
		]),
	);
	const selection = { playing: true, background: false, keepPrevious: true };
	try {
		player.select({ ...selection, cue: first, next, position: 0 });
		await started.promise;
		player.select({ ...selection, cue: next, position: 1 });
		jest.advanceTimersByTime(4_000);
		expect(media[0].paused).toBe(false);
		expect(reported).toBe(first.key);
		pending.resolve(null);
		await pending.promise;
		await Promise.resolve();
		expect(media[0].paused).toBe(false);
		expect(reported).toBe(first.key);
		player.setForeground(false);
		expect(media[0].paused).toBe(true);
	} finally {
		pending.resolve(null);
		player.dispose();
		mount.mockRestore();
		jest.useRealTimers();
	}
});

test("the soundtrack switches after shared chapters when the next cue loads a different recording", async () => {
	jest.useFakeTimers();
	const opening = cue("Opening", "CaTiiF16iEs");
	const album = cue("Album", "CaTiiF16iEs");
	const first = preparedSong("CaTiiF16iEs", "Opening song");
	const alternate = preparedSong("H6fSsLmIhW4", "Album song");
	const pending = Promise.withResolvers<typeof alternate>();
	const prepared = new Map<string, typeof first | typeof pending.promise>([
		[opening.key, first],
		[album.key, pending.promise],
	]);
	const openingPlaying = Promise.withResolvers<void>();
	const albumPlaying = Promise.withResolvers<void>();
	const media = [mediaElement(), mediaElement()];
	const mount = spyOn(PlaybackDeck.prototype, "mount").mockResolvedValue(
		undefined,
	);
	const player = new WrappedPreviewPlayer(
		media as unknown as HTMLVideoElement[],
		0.5,
		({ song, status }) => {
			if (status !== "playing") return;
			if (song?.id === first.song.id) openingPlaying.resolve();
			if (song?.id === alternate.song.id) albumPlaying.resolve();
		},
		prepared,
	);
	const playing = { playing: true, background: false };
	try {
		player.select({ ...playing, cue: opening, next: album, position: 0 });
		await openingPlaying.promise;
		expect(mount.mock.calls[0]?.[1].previewEnd).toBeUndefined();
		media[0].currentTime = 75;
		for (let position = 1; position < 4; position++)
			player.select({ ...playing, cue: opening, next: album, position });
		player.select({
			...playing,
			cue: opening,
			next: album,
			position: 1,
			seek: 1,
		});
		expect(media[0].currentTime).toBe(75);
		expect(media[0].paused).toBe(false);

		player.select({ ...playing, cue: album, position: 4, seek: 1 });
		jest.advanceTimersByTime(2_000);
		expect(media[0].paused).toBe(true);
		prepared.set(album.key, alternate);
		pending.resolve(alternate);
		await albumPlaying.promise;
		expect(media[1].paused).toBe(false);
		expect(mount).toHaveBeenCalledTimes(2);
	} finally {
		player.dispose();
		pending.resolve(alternate);
		mount.mockRestore();
		jest.useRealTimers();
	}
});

test.each(["stalls", "is interrupted"] as const)(
	"when a crossfade %s, the incoming deck starts on its own",
	async (failure) => {
		jest.useFakeTimers();
		const opening = cue("Opening", "CaTiiF16iEs");
		const album = cue("Album", "H6fSsLmIhW4");
		const first = preparedSong("CaTiiF16iEs", "Opening song");
		const second = preparedSong("H6fSsLmIhW4", "Album song");
		const prepared = new Map([
			[opening.key, first],
			[album.key, second],
		]);
		const mounted = Promise.withResolvers<void>();
		const openingPlaying = Promise.withResolvers<void>();
		const albumPlaying = Promise.withResolvers<void>();
		const crossfadeStarted = Promise.withResolvers<void>();
		const stalled = Promise.withResolvers<void>();
		const media = [mediaElement(), mediaElement()];
		const play = spyOn(media[1], "play").mockImplementationOnce(async () => {
			crossfadeStarted.resolve();
			if (failure === "is interrupted")
				throw new DOMException("Playback start interrupted", "AbortError");
			await stalled.promise;
		});
		const mount = spyOn(PlaybackDeck.prototype, "mount").mockImplementation(
			async (source) => {
				if (source === second.source) mounted.resolve();
			},
		);
		const player = new WrappedPreviewPlayer(
			media as unknown as HTMLVideoElement[],
			0.5,
			({ song, status }) => {
				if (status !== "playing") return;
				if (song?.id === first.song.id) openingPlaying.resolve();
				if (song?.id === second.song.id) albumPlaying.resolve();
			},
			prepared,
		);
		const playing = { playing: true, background: false };
		try {
			player.select({ ...playing, cue: opening, next: album, position: 0 });
			await mounted.promise;
			await openingPlaying.promise;
			player.select({ ...playing, cue: album, position: 1 });
			await crossfadeStarted.promise;
			if (failure === "stalls") jest.advanceTimersByTime(4_000);
			await albumPlaying.promise;
			expect(media[0].paused).toBe(true);
			expect(media[1].paused).toBe(false);
			expect(media[1].volume).toBe(0.5);
			expect(play).toHaveBeenCalledTimes(2);
		} finally {
			player.dispose();
			stalled.resolve();
			mount.mockRestore();
			jest.useRealTimers();
		}
	},
);

test.each([
	"normal handoff",
	"incoming song ending early",
	"short carousel handoff",
] as const)(
	"crossfade starts with valid gains and handles the %s",
	async (handoff) => {
		const first = cue("Opening", "CaTiiF16iEs");
		const next = cue("Album", "H6fSsLmIhW4");
		const media = [mediaElement(), mediaElement()];
		const start = Promise.withResolvers<void>();
		const requested = Promise.withResolvers<FrameRequestCallback>();
		const savedFrame = Object.getOwnPropertyDescriptor(
			globalThis,
			"requestAnimationFrame",
		);
		const savedCancel = Object.getOwnPropertyDescriptor(
			globalThis,
			"cancelAnimationFrame",
		);
		Object.defineProperty(globalThis, "cancelAnimationFrame", {
			configurable: true,
			value: () => undefined,
		});
		let frame: FrameRequestCallback | undefined;
		Object.defineProperty(globalThis, "requestAnimationFrame", {
			configurable: true,
			value: (callback: FrameRequestCallback) => {
				frame = callback;
				requested.resolve(callback);
				return 1;
			},
		});
		const mount = spyOn(PlaybackDeck.prototype, "mount").mockResolvedValue(
			undefined,
		);
		const player = new WrappedPreviewPlayer(
			media as unknown as HTMLVideoElement[],
			0.5,
			(state) => {
				if (state.status === "playing") start.resolve();
			},
			new Map(
				[first, next].map(({ key, tracks }) => [
					key,
					preparedSong(tracks[0].videoId ?? "", key),
				]),
			),
		);
		try {
			const playing = { playing: true, background: false };
			const crossfadeSeconds =
				handoff === "short carousel handoff" ? 0.34 : undefined;
			player.select({ ...playing, cue: first, next, position: 0 });
			await start.promise;
			player.select({ ...playing, cue: next, position: 1, crossfadeSeconds });
			const firstFrame = await requested.promise;
			firstFrame(0);
			expect(media[0].volume).toBe(0.5);
			expect(media[1].volume).toBe(0);
			if (handoff === "incoming song ending early") {
				media[1].currentTime = 1;
				media[1].ended = true;
				media[1].pause();
				media[1].dispatchEvent(new Event("ended"));
				expect(media[1].currentTime).toBe(0);
				expect(media[1].paused).toBe(false);
			} else if (crossfadeSeconds) {
				frame?.(170);
				expect(media[0].paused).toBe(false);
				expect(media[1].volume).toBeCloseTo(0.5 * Math.SQRT1_2);
				frame?.(340);
			} else {
				media[0].currentTime = 180;
				media[0].ended = true;
				media[0].pause();
				media[0].dispatchEvent(new Event("ended"));
				expect(media[0].currentTime).toBe(180);
				frame?.(1_100);
			}
			expect(media[0].paused).toBe(true);
			expect(media[1].volume).toBe(0.5);
		} finally {
			player.dispose();
			mount.mockRestore();
			if (savedFrame)
				Object.defineProperty(globalThis, "requestAnimationFrame", savedFrame);
			else Reflect.deleteProperty(globalThis, "requestAnimationFrame");
			if (savedCancel)
				Object.defineProperty(globalThis, "cancelAnimationFrame", savedCancel);
			else Reflect.deleteProperty(globalThis, "cancelAnimationFrame");
		}
	},
);

test("resuming a cue during an interrupted play starts a fresh attempt", async () => {
	const firstStart = Promise.withResolvers<void>();
	const delayedPlay = Promise.withResolvers<void>();
	const resumed = Promise.withResolvers<void>();
	const media = mediaElement();
	const play = spyOn(media, "play").mockImplementationOnce(async () => {
		media.paused = false;
		firstStart.resolve();
		await delayedPlay.promise;
	});
	const load = spyOn(trackSource, "loadTrack").mockImplementation(
		async (_, song) => ({ song }),
	);
	const player = new WrappedPreviewPlayer(
		[media as unknown as HTMLVideoElement],
		0,
		({ status }) => {
			if (status === "playing") resumed.resolve();
		},
	);
	const selection = {
		cue: cue("Opening", "CaTiiF16iEs"),
		position: 0,
		playing: true,
		background: false,
	};
	try {
		player.select(selection);
		await firstStart.promise;
		player.select({ ...selection, playing: false });
		expect(media.paused).toBe(true);
		player.select({ ...selection, seek: 1 });
		expect(play).toHaveBeenCalledTimes(2);
		await resumed.promise;
		delayedPlay.resolve();
		expect(media.paused).toBe(false);
	} finally {
		delayedPlay.resolve();
		player.dispose();
		load.mockRestore();
	}
});

test("the soundtrack pauses while hidden and resumes without moving its playhead", async () => {
	const selected = cue("Opening", "CaTiiF16iEs");
	const ready = Promise.withResolvers<void>();
	const playing = Promise.withResolvers<void>();
	const media = mediaElement();
	const play = spyOn(media, "play");
	const mount = spyOn(PlaybackDeck.prototype, "mount").mockResolvedValue(
		undefined,
	);
	const player = new WrappedPreviewPlayer(
		[media as unknown as HTMLVideoElement],
		0.5,
		({ status }) => {
			if (status === "ready") ready.resolve();
			if (status === "playing") playing.resolve();
		},
		new Map([[selected.key, preparedSong("CaTiiF16iEs", "Opening")]]),
	);
	const selection = {
		cue: selected,
		position: 0,
		playing: true,
		background: false,
	};
	try {
		player.setForeground(false);
		player.select(selection);
		await ready.promise;
		player.play();
		expect(play).not.toHaveBeenCalled();
		expect(media.paused).toBe(true);

		player.setForeground(true);
		await playing.promise;
		media.currentTime = 27;
		player.setForeground(false);
		expect(media.paused).toBe(true);
		player.setForeground(true);
		expect(media.paused).toBe(false);
		expect(media.currentTime).toBe(27);
		expect(play).toHaveBeenCalledTimes(2);

		player.setForeground(false);
		player.select({ ...selection, playing: false });
		player.setForeground(true);
		expect(media.paused).toBe(true);
		expect(play).toHaveBeenCalledTimes(2);
	} finally {
		player.dispose();
		mount.mockRestore();
	}
});

test.each([0, 12.5])(
	"an ended song returns to its %s second cue while shared chapters preserve its playhead",
	async (startAt) => {
		const selected = cue("Finale", "CaTiiF16iEs");
		const media = mediaElement();
		const play = spyOn(media, "play");
		const playing = [
			Promise.withResolvers<void>(),
			Promise.withResolvers<void>(),
		];
		const song = {
			id: "CaTiiF16iEs",
			title: "Finale",
			artist: "Artist",
			thumbnail: "",
		};
		const mount = spyOn(PlaybackDeck.prototype, "mount").mockResolvedValue(
			undefined,
		);
		const prepared = new Map([
			[
				selected.key,
				{
					song,
					startAt,
					source: { kind: "file", path: "test", duration: 30 } as const,
				},
			],
		]);
		const player = new WrappedPreviewPlayer(
			[media as unknown as HTMLVideoElement],
			0,
			({ status }) => {
				if (status === "playing") playing.shift()?.resolve();
			},
			prepared,
		);
		const selection = {
			cue: selected,
			position: 4,
			playing: true,
			background: false,
		};
		try {
			const [first, repeated] = playing;
			player.select(selection);
			await first.promise;
			media.currentTime = 18;
			media.dispatchEvent(new Event("waiting"));
			expect(media.currentTime).toBe(18);
			expect(play).toHaveBeenCalledTimes(1);

			media.currentTime = 30;
			media.ended = true;
			media.pause();
			media.dispatchEvent(new Event("ended"));
			await repeated.promise;
			expect(media.currentTime).toBe(startAt);
			expect(media.paused).toBe(false);
			expect(play).toHaveBeenCalledTimes(2);

			media.currentTime = 2;
			player.select({ ...selection, position: 5 });
			player.select({ ...selection, position: 4, seek: 1 });
			expect(media.currentTime).toBe(2);
			expect(play).toHaveBeenCalledTimes(2);
			expect(mount).toHaveBeenCalledTimes(1);
		} finally {
			player.dispose();
			mount.mockRestore();
		}
	},
);

test.each(["pausing", "hiding", "closing", "switching cues"] as const)(
	"a native preview orders the loop seek and does not restart after %s",
	async (interrupt) => {
		const selected = cue("Finale", "CaTiiF16iEs");
		const prepared = preparedSong("CaTiiF16iEs", "Finale");
		const next = cue("Next", "H6fSsLmIhW4");
		const events = new EventTarget();
		const mounted = Promise.withResolvers<string>();
		const rewound = Promise.withResolvers<void>();
		const abandoned = Promise.withResolvers<void>();
		const seeks = [rewound.promise, abandoned.promise];
		const playing = [
			Promise.withResolvers<void>(),
			Promise.withResolvers<void>(),
		];
		const commands: Record<string, unknown>[] = [];
		const native = new NativeAudioElement(2, {
			events,
			command: async (command) => {
				commands.push(command);
				if (command.op === "load") mounted.resolve(String(command.id));
				if (command.op === "seek") await seeks.shift();
			},
			append: async () => true,
		});
		const player = new WrappedPreviewPlayer(
			[native],
			0,
			({ status }) => {
				if (status === "playing") playing.shift()?.resolve();
			},
			new Map([
				[selected.key, prepared],
				[next.key, preparedSong("H6fSsLmIhW4", "Next")],
			]),
		);
		try {
			const [first, repeated] = playing;
			const selection = {
				cue: selected,
				position: 0,
				playing: true,
				background: false,
			};
			player.select(selection);
			const id = await mounted.promise;
			const report = (state: NativeAudioEvent) =>
				events.dispatchEvent(
					new CustomEvent(NATIVE_AUDIO_EVENT, {
						detail: { deck: 2, id, duration: 180, ...state },
					}),
				);
			report({ type: "state", ready: true, paused: true });
			await first.promise;
			report({ type: "state", ended: true, position: 180, paused: true });
			expect(commands.at(-1)).toMatchObject({ op: "seek", id, value: 0 });
			player.select({ ...selection, playing: false });
			player.select(selection);
			expect(commands.filter(({ op }) => op === "play")).toHaveLength(1);
			expect(commands.filter(({ op }) => op === "seek")).toHaveLength(1);
			rewound.resolve();
			await repeated.promise;
			expect(commands.at(-1)).toMatchObject({ op: "play", id });
			expect(commands.filter(({ op }) => op === "load")).toHaveLength(1);

			report({ type: "state", ready: true, paused: false, position: 0 });
			report({ type: "state", ended: true, position: 180, paused: true });
			expect(commands.filter(({ op }) => op === "seek")).toHaveLength(2);
			if (interrupt === "pausing")
				player.select({ ...selection, playing: false });
			else if (interrupt === "hiding") player.setForeground(false);
			else if (interrupt === "closing") player.dispose();
			else player.select({ ...selection, cue: next, position: 1 });
			abandoned.resolve();
			await new Promise<void>((resolve) => setTimeout(resolve, 0));
			expect(
				commands.filter(
					(command) => command.op === "play" && command.id === id,
				),
			).toHaveLength(2);
		} finally {
			rewound.resolve();
			abandoned.resolve();
			player.dispose();
		}
	},
);

test("preparation retains complete songs and shares them across chapters", async () => {
	const earlier = cue("Earlier", "CaTiiF16iEs");
	const later = cue("Later", "CaTiiF16iEs");
	const finale = cue("Finale", "H6fSsLmIhW4");
	const stop = mock(() => undefined);
	const load = spyOn(trackSource, "prepareTrackSource").mockImplementation(
		async (song, _options, prepare) => ({
			track: { song },
			prepared: await prepare({
				kind: "stream",
				duration: 30,
				open: async () => () => {
					let segments = 0;
					return {
						mime: 'audio/webm; codecs="opus"',
						audio: new ReadableStream<Uint8Array>(
							{
								pull(controller) {
									if (segments === 3) controller.close();
									else controller.enqueue(Uint8Array.of(++segments));
								},
							},
							{ highWaterMark: 0 },
						),
						readThrough: (milliseconds) => segments * 10_000 >= milliseconds,
						dispose: stop,
					};
				},
			}),
		}),
	);
	const controller = new AbortController();
	try {
		const loading = startWrappedSoundtrack(
			[earlier, later, finale],
			controller.signal,
			[],
		);
		await loading.complete;
		const shared = (await loading.prepared.get(earlier.key))?.source;
		const encore = (await loading.prepared.get(finale.key))?.source;
		expect(shared).toBe((await loading.prepared.get(later.key))?.source);
		if (shared?.kind !== "stream" || encore?.kind !== "stream")
			throw new Error("Missing retained audio");
		const fromShared = await shared.open(controller.signal);
		const fromFinale = await encore.open(controller.signal);
		for (const start of [fromShared, fromFinale, fromShared]) {
			const bytes = new Uint8Array(
				await new Response(start(0).audio).arrayBuffer(),
			);
			expect([...bytes]).toEqual([1, 2, 3]);
		}
		expect(load).toHaveBeenCalledTimes(2);
		expect(stop).toHaveBeenCalledTimes(2);
	} finally {
		controller.abort();
		load.mockRestore();
	}
});

test.each([
	["CaTiiF16iEs", 22],
	["H6fSsLmIhW4", 0],
	[undefined, 0],
] as const)(
	"preparation uses a highlight only for its saved video (%s)",
	async (videoId, startAt) => {
		const selected = cue("Opening", "CaTiiF16iEs");
		const song = {
			id: "CaTiiF16iEs",
			title: "Opening",
			artist: "Artist",
			thumbnail: "",
		};
		const prepare = spyOn(trackSource, "prepareTrackSource").mockImplementation(
			async (song, _options, mount) => ({
				track: { song },
				prepared: await mount({
					kind: "stream",
					duration: 90,
					videoId,
					open: async () => () => ({
						mime: "audio/mp4",
						audio: new ReadableStream<Uint8Array>({
							start(controller) {
								controller.enqueue(Uint8Array.of(1));
								controller.close();
							},
						}),
						dispose: () => undefined,
					}),
				}),
			}),
		);
		try {
			const soundtrack = startWrappedSoundtrack(
				[selected],
				new AbortController().signal,
				[
					{
						key: selected.key,
						song,
						highlight: {
							startMs: 22_000,
							endMs: 48_000,
							durationMs: 90_000,
							label: "chorus",
						},
					},
				],
			);
			expect((await soundtrack.prepared.get(selected.key))?.startAt).toBe(
				startAt,
			);
			await soundtrack.complete;
		} finally {
			prepare.mockRestore();
		}
	},
);

test("closing during soundtrack preparation cancels the audio producer", async () => {
	const controller = new AbortController();
	const started = Promise.withResolvers<void>();
	const cancel = mock(() => undefined);
	const dispose = mock(() => undefined);
	const load = spyOn(trackSource, "prepareTrackSource").mockImplementation(
		async (song, _options, prepare) => ({
			track: { song },
			prepared: await prepare({
				kind: "stream",
				duration: 30,
				open: async () => () => ({
					mime: 'audio/webm; codecs="opus"',
					audio: new ReadableStream<Uint8Array>({
						pull: () => started.resolve(),
						cancel,
					}),
					dispose,
				}),
			}),
		}),
	);
	try {
		const loading = startWrappedSoundtrack(
			[cue("Opening", "CaTiiF16iEs")],
			controller.signal,
			[],
		);
		await started.promise;
		controller.abort();
		await loading.complete;
		expect(await loading.prepared.get("Opening")).toBeNull();
		expect(cancel).toHaveBeenCalledTimes(1);
		expect(dispose).toHaveBeenCalledTimes(1);
	} finally {
		controller.abort();
		load.mockRestore();
	}
});

test("a retained soundtrack reports a download failure after its buffered audio", async () => {
	const selected = cue("Opening", "CaTiiF16iEs");
	const producer =
		Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>();
	const load = spyOn(trackSource, "prepareTrackSource").mockImplementation(
		async (song, _options, prepare) => ({
			track: { song },
			prepared: await prepare({
				kind: "stream",
				duration: 180,
				open: async () => () => ({
					mime: "audio/webm",
					readThrough: () => true,
					dispose: () => undefined,
					audio: new ReadableStream<Uint8Array>({
						start(controller) {
							producer.resolve(controller);
						},
					}),
				}),
			}),
		}),
	);
	const controller = new AbortController();
	try {
		const soundtrack = startWrappedSoundtrack(
			[selected],
			controller.signal,
			[],
		);
		const stream = await producer.promise;
		stream.enqueue(Uint8Array.of(1));
		await soundtrack.ready;
		const retained = (await soundtrack.prepared.get(selected.key))?.source;
		if (retained?.kind !== "stream") throw new Error("Missing retained audio");
		const reader = (await retained.open(controller.signal))(
			0,
		).audio.getReader();
		expect(await reader.read()).toEqual({
			value: Uint8Array.of(1),
			done: false,
		});
		const error = new Error("The download was interrupted");
		stream.error(error);
		await expect(reader.read()).rejects.toBe(error);
		await soundtrack.complete;
	} finally {
		controller.abort();
		load.mockRestore();
	}
});

test("later cues can buffer while the first two songs continue past the startup deadline", async () => {
	jest.useFakeTimers();
	const first = cue("Opening", "CaTiiF16iEs");
	const next = cue("Next", "H6fSsLmIhW4");
	const later = cue("Later", "Nr0aDCmAh2k");
	const started = [first, next, later].map(() =>
		Promise.withResolvers<ReadableStreamDefaultController<Uint8Array>>(),
	);
	const loadSignals: AbortSignal[] = [];
	const load = spyOn(trackSource, "prepareTrackSource").mockImplementation(
		async (song, { signal }, prepare) => {
			const index = loadSignals.push(signal) - 1;
			return {
				track: { song },
				prepared: await prepare({
					kind: "stream",
					duration: 180,
					open: async () => () => ({
						mime: 'audio/webm; codecs="opus"',
						readThrough: (time) => time <= 4_000,
						dispose: () => undefined,
						audio: new ReadableStream<Uint8Array>({
							start(controller) {
								started[index].resolve(controller);
							},
						}),
					}),
				}),
			};
		},
	);
	const controller = new AbortController();
	try {
		const loading = startWrappedSoundtrack(
			[first, first, next, later],
			controller.signal,
			[],
		);
		const segments = await Promise.all(
			started.slice(0, 2).map(({ promise }) => promise),
		);
		for (const stream of segments) stream.enqueue(Uint8Array.of(1));
		await loading.ready;
		const prepared = await loading.prepared.get(first.key);
		if (prepared?.source.kind !== "stream")
			throw new Error("Missing initial audio");
		const reader = (await prepared.source.open(controller.signal))(
			0,
		).audio.getReader();
		expect(await reader.read()).toEqual({
			value: Uint8Array.of(1),
			done: false,
		});
		const laterStream = await started[2].promise;
		laterStream.enqueue(Uint8Array.of(1));
		expect(await loading.prepared.get(later.key)).toBeTruthy();
		jest.advanceTimersByTime(35_000);
		expect(loadSignals.every((signal) => !signal.aborted)).toBe(true);
		for (const stream of segments) {
			stream.enqueue(Uint8Array.of(2));
			stream.close();
		}
		expect(await reader.read()).toEqual({
			value: Uint8Array.of(2),
			done: false,
		});
		expect(await reader.read()).toEqual({ value: undefined, done: true });
		controller.abort();
		await loading.complete;
		expect(loadSignals.every((signal) => signal.aborted)).toBe(true);
	} finally {
		controller.abort();
		load.mockRestore();
		jest.useRealTimers();
	}
});

test("rewinding stops an unrelated preview while the earlier track loads", async () => {
	const earlier = cue("Earlier", "CaTiiF16iEs");
	const later = cue("Later", "H6fSsLmIhW4");
	const earlierLoad = Promise.withResolvers<void>();
	const earlierPlaying = Promise.withResolvers<void>();
	const laterPlaying = Promise.withResolvers<void>();
	const media = [mediaElement(), mediaElement()];
	const load = spyOn(trackSource, "loadTrack").mockImplementation(
		async (_, song) => {
			if (song.title === earlier.key) await earlierLoad.promise;
			return { song };
		},
	);
	const player = new WrappedPreviewPlayer(
		media as unknown as HTMLVideoElement[],
		0.5,
		({ status, song }) => {
			if (status !== "playing") return;
			if (song?.title === later.key) laterPlaying.resolve();
			if (song?.title === earlier.key) earlierPlaying.resolve();
		},
	);
	try {
		player.select({
			position: 2,
			cue: later,
			playing: true,
			background: false,
		});
		await laterPlaying.promise;
		expect(media.some(({ paused }) => !paused)).toBe(true);

		player.select({
			position: 1,
			cue: earlier,
			playing: true,
			background: false,
		});
		expect(media.every(({ paused }) => paused)).toBe(true);
		earlierLoad.resolve();
		await earlierPlaying.promise;

		const playingDeck = media.find(({ paused }) => !paused);
		if (!playingDeck) throw new Error("Expected playback");
		playingDeck.currentTime = 6;
		const sameSong = {
			...earlier,
			key: "Same song in another chapter",
			tracks: earlier.tracks.map((track) => ({ ...track, videoId: undefined })),
		};
		player.select({
			position: 0,
			cue: sameSong,
			playing: true,
			background: false,
			seek: 1,
		});
		expect(playingDeck.paused).toBe(false);
		expect(playingDeck.currentTime).toBe(6);
		expect(load).toHaveBeenCalledTimes(2);
	} finally {
		player.dispose();
		load.mockRestore();
	}
});
