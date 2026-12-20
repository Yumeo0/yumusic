import { expect, spyOn, test } from "bun:test";
import * as core from "@tauri-apps/api/core";
import { NATIVE_AUDIO_EVENT, NativeAudioElement } from "./native-audio";
import { PlaybackDeck } from "./playback-deck";

const prepare = { autoPlay: false, volume: () => 0.5 };
const local = { kind: "file", path: "download.m4a", duration: 80 } as const;

function nativeDeck() {
	const events = new EventTarget();
	const commands: Record<string, unknown>[] = [];
	const media = new NativeAudioElement(0, {
		events,
		command: async (command) => {
			commands.push(command);
		},
		append: async () => true,
	});
	const deck = new PlaybackDeck({ current: media });
	const ready = (id: unknown, position = 0) =>
		events.dispatchEvent(
			new CustomEvent(NATIVE_AUDIO_EVENT, {
				detail: {
					type: "state",
					deck: 0,
					id,
					ready: true,
					paused: true,
					position,
				},
			}),
		);
	const fail = (id: unknown, message: string) =>
		events.dispatchEvent(
			new CustomEvent(NATIVE_AUDIO_EVENT, {
				detail: { type: "error", deck: 0, id, message },
			}),
		);
	return { deck, media, commands, ready, fail };
}

test("preparation waits for native playable data and leaves the deck paused", async () => {
	const { deck, media, commands, ready } = nativeDeck();
	try {
		const preparing = deck.mount(local, prepare);
		await Promise.resolve();
		expect(deck.ready).toBe(false);
		ready(commands.find((command) => command.op === "load")?.id);
		await preparing;
		expect(deck.ready).toBe(true);
		expect(media.paused).toBe(true);
	} finally {
		deck.reset();
		media.dispose();
	}
});

test("native teardown distinguishes skipping from stopping playback", async () => {
	const { deck, media, commands, ready } = nativeDeck();
	try {
		for (const replacing of [true, false]) {
			const mounting = deck.mount(local, { ...prepare, autoPlay: true });
			const id = commands.findLast((command) => command.op === "load")?.id;
			ready(id);
			await mounting;
			if (replacing) deck.reset({ replacing: true });
			else deck.reset();
			expect(commands.at(-1)).toEqual({
				op: "stop",
				deck: 0,
				id,
				...(replacing ? { replacing: true } : {}),
			});
		}
	} finally {
		media.dispose();
	}
});

test("playing a prepared native deck uses the existing media id without reloading", async () => {
	const { deck, media, commands, ready } = nativeDeck();
	try {
		const preparing = deck.mount(local, prepare);
		const id = commands.find((command) => command.op === "load")?.id;
		ready(id);
		await preparing;
		expect(await deck.play()).toBe(true);
		expect(commands.filter((command) => command.op === "load")).toHaveLength(1);
		expect(commands.at(-1)).toMatchObject({ op: "play", id });
	} finally {
		deck.reset();
		media.dispose();
	}
});

test("a Wrapped deck waits for the chorus seek before it can play", async () => {
	const { deck, media, commands, ready } = nativeDeck();
	try {
		const mounting = deck.mount(local, { ...prepare, previewStart: 26.4 });
		const id = commands.find((command) => command.op === "load")?.id;
		ready(id);
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(commands.at(-1)).toMatchObject({ op: "seek", id, value: 26.4 });
		expect(deck.ready).toBe(false);
		ready(id, 26.4);
		await mounting;
		expect(deck.ready).toBe(true);
		expect(media.currentTime).toBe(26.4);
		expect(media.paused).toBe(true);
	} finally {
		deck.reset();
		media.dispose();
	}
});

test("readiness from a superseded file cannot complete or reset its replacement", async () => {
	const { deck, media, commands, ready } = nativeDeck();
	try {
		const first = deck.mount(local, prepare);
		const replacement = deck.mount(
			{ ...local, path: "replacement.m4a" },
			prepare,
		);
		const [previous, current] = commands.filter(
			(command) => command.op === "load",
		);
		ready(previous.id);
		await expect(first).rejects.toHaveProperty("name", "AbortError");
		expect(deck.ready).toBe(false);
		expect(media.src).toBe(`native:${current.id}`);
		ready(current.id);
		await replacement;
		expect(deck.ready).toBe(true);
	} finally {
		deck.reset();
		media.dispose();
	}
});

function browserDeck() {
	const media = Object.assign(new EventTarget(), {
		src: "",
		preload: "",
		buffered: { length: 0 },
		readyState: 0,
		paused: true,
		volume: 0,
		pause() {
			this.paused = true;
		},
		load() {
			this.readyState = 0;
		},
		removeAttribute(name: "src" | "preload") {
			this[name] = "";
		},
		async play() {
			this.paused = false;
		},
	});
	const deck = new PlaybackDeck({
		current: media as unknown as HTMLVideoElement,
	});
	return { deck, media };
}

test("a local preload is released on navigation and claimed only by a matching selection", async () => {
	const convert = spyOn(core, "convertFileSrc").mockImplementation(
		(path) => `asset://${path}`,
	);
	const { deck, media } = browserDeck();
	try {
		const leave = deck.preloadFile("first.m4a");
		expect(media.paused).toBe(true);
		expect(media.preload).toBe("auto");
		leave?.();
		expect(media.src).toBe("");
		const cleanup = deck.preloadFile(local.path);
		media.readyState = 4;
		deck.reset({ replacing: true });
		const playing = deck.mount(local, { ...prepare, autoPlay: true });
		cleanup?.();
		expect(media.readyState).toBe(4);
		expect(media.paused).toBe(false);
		await playing;
		expect(media.src).toBe("asset://download.m4a");
		expect(deck.preloadFile("other.m4a")).toBeUndefined();
		deck.reset();
		const stale = deck.preloadFile("other.m4a");
		const different = deck.mount(local, prepare);
		stale?.();
		expect(media.src).toBe("asset://download.m4a");
		media.readyState = 4;
		media.dispatchEvent(new Event("canplay"));
		await different;
		expect(media.paused).toBe(true);
	} finally {
		convert.mockRestore();
		deck.reset();
	}
});

test("the browser opens one media pipeline per selection and releases unclaimed streams", async () => {
	const { deck, media } = browserDeck();
	const descriptor = Object.getOwnPropertyDescriptor(globalThis, "MediaSource");
	const sources: TestSource[] = [];
	class TestSource extends EventTarget {
		readyState = "closed";
		addSourceBuffer = () => {
			media.readyState = 2;
			media.dispatchEvent(new Event("canplay"));
			return {};
		};
	}
	Object.defineProperty(globalThis, "MediaSource", {
		configurable: true,
		value: TestSource,
	});
	const create = spyOn(URL, "createObjectURL").mockImplementation((source) => {
		sources.push(source as unknown as TestSource);
		return `blob:stream-${sources.length}`;
	});
	const revoke = spyOn(URL, "revokeObjectURL").mockImplementation(
		() => undefined,
	);
	const audio = new ReadableStream<Uint8Array>();
	const stream = {
		kind: "stream" as const,
		duration: 120,
		open: async () => () => ({
			audio,
			mime: "audio/mp4",
			dispose: () => undefined,
		}),
	};
	try {
		const cancel = deck.preloadStream();
		expect(media.src).toBe("blob:stream-1");
		cancel?.();
		expect(revoke).toHaveBeenCalledWith("blob:stream-1");
		expect(media.src).toBe("");
		const release = deck.preloadStream();
		cancel?.();
		expect(media.src).toBe("blob:stream-2");
		sources[1].readyState = "open";
		await deck.mount(stream, prepare);
		release?.();
		expect(media.src).toBe("blob:stream-2");
		expect(media.paused).toBe(true);
		expect(deck.ready).toBe(true);
		expect(deck.preloadStream()).toBeUndefined();
		expect(create).toHaveBeenCalledTimes(2);
		deck.reset();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(revoke).toHaveBeenCalledWith("blob:stream-2");
		expect(audio.locked).toBe(false);
	} finally {
		deck.reset();
		create.mockRestore();
		revoke.mockRestore();
		if (descriptor)
			Object.defineProperty(globalThis, "MediaSource", descriptor);
		else Reflect.deleteProperty(globalThis, "MediaSource");
	}
});

test("browser autoplay denial leaves a downloaded track ready for manual resume", async () => {
	let hasGesture = false;
	const media = Object.assign(new EventTarget(), {
		src: "",
		readyState: 0,
		error: null,
		paused: true,
		volume: 1,
		pause() {
			this.paused = true;
		},
		load() {
			this.readyState = 0;
		},
		removeAttribute() {
			this.src = "";
		},
		async play() {
			if (!hasGesture)
				throw new DOMException("Interaction required", "NotAllowedError");
			this.paused = false;
		},
	});
	const deck = new PlaybackDeck({
		current: media as unknown as HTMLVideoElement,
	});
	const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
	Object.defineProperty(globalThis, "window", {
		configurable: true,
		value: {
			__TAURI_INTERNALS__: { convertFileSrc: () => "asset://download.m4a" },
		},
	});
	let mounting: Promise<void>;
	try {
		mounting = deck.mount(local, { ...prepare, autoPlay: true });
	} finally {
		if (originalWindow)
			Object.defineProperty(globalThis, "window", originalWindow);
		else Reflect.deleteProperty(globalThis, "window");
	}
	media.readyState = 4;
	media.dispatchEvent(new Event("canplay"));
	await mounting;
	expect(deck.ready).toBe(true);
	expect(media.paused).toBe(true);
	expect(media.src).toBe("asset://download.m4a");
	hasGesture = true;
	await media.play();
	expect(media.paused).toBe(false);
	deck.reset();
});

test("a streamed track can be mounted again after a late decoder failure", async () => {
	const { deck, media, commands, ready, fail } = nativeDeck();
	const failure = Promise.withResolvers<unknown>();
	let opens = 0;
	let disposals = 0;
	const source = {
		kind: "stream" as const,
		duration: 60,
		open: async () => {
			opens++;
			return () => ({
				mime: "audio/mp4",
				audio: new ReadableStream<Uint8Array>(),
				dispose() {
					disposals++;
				},
			});
		},
	};
	const prepareStream = async () => {
		const pending = deck.mount(source, {
			...prepare,
			onPlaybackError: failure.resolve,
		});
		await Promise.resolve();
		const id = commands.findLast((command) => command.op === "load")?.id;
		ready(id);
		await pending;
		return id;
	};
	try {
		const first = await prepareStream();
		fail(first, "Decoder lost the stream");
		expect(await failure.promise).toHaveProperty(
			"message",
			"Decoder lost the stream",
		);
		expect(deck.ready).toBe(false);
		expect(media.src).toBe("");
		await Promise.resolve();
		expect(disposals).toBe(1);
		const second = await prepareStream();
		expect(deck.ready).toBe(true);
		expect(second).not.toBe(first);
		expect(opens).toBe(2);
	} finally {
		deck.reset();
		media.dispose();
	}
});
