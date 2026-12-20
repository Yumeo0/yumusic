import { describe, expect, test } from "bun:test";
import {
	bufferedAhead,
	containsTime,
	mountBufferedAudio,
} from "./media-buffer";

const ranges = (values: number[][]): TimeRanges => ({
	length: values.length,
	start: (i) => values[i][0],
	end: (i) => values[i][1],
});

describe("audio buffer window", () => {
	test("a slow media source keeps the audio reader locked until playback is cancelled", async () => {
		const controller = new AbortController();
		const audio = new ReadableStream<Uint8Array>();
		const source = Object.assign(new EventTarget(), { readyState: "closed" });
		const objectUrl = URL.createObjectURL(new Blob());
		const media = Object.assign(new EventTarget(), { src: objectUrl });
		const mounting = mountBufferedAudio(
			media as unknown as HTMLMediaElement,
			() => ({ audio, mime: "audio/mp4", dispose: () => undefined }),
			{ signal: controller.signal, duration: 60 },
			{ source: source as MediaSource, objectUrl },
		);
		expect(audio.locked).toBe(true);
		media.src = "replacement";
		controller.abort();
		await expect(mounting).rejects.toHaveProperty("name", "AbortError");
		expect(audio.locked).toBe(false);
		expect(media.src).toBe("replacement");
	});

	test("counts only contiguous audio ahead, not later buffered islands", () => {
		const buffered = ranges([
			[0, 20],
			[60, 100],
		]);
		expect(bufferedAhead(buffered, 10)).toBe(10);
		expect(bufferedAhead(buffered, 35)).toBe(0);
		expect(bufferedAhead(buffered, 75)).toBe(25);
	});
	test("seeks to evicted data and the end of a range require a new stream", () => {
		const buffered = ranges([[30, 75]]);
		expect(containsTime(buffered, 5)).toBe(false);
		expect(containsTime(buffered, 30)).toBe(true);
		expect(containsTime(buffered, 75)).toBe(false);
		expect(containsTime(ranges([]), 0)).toBe(false);
	});
});
