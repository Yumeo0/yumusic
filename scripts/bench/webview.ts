import { launch } from "./setup";
import "@/main";
import { invoke } from "@tauri-apps/api/core";
import type { PlaylistView } from "@/lib/music/playlist";
import {
	PLAYLIST_CACHE_PREFIX,
	writeCache,
	writeLibraryCache,
} from "@/lib/stores/playlist-cache";
import { bytesToBase64 } from "@/lib/utils/base64";
import { wrappedRange } from "@/lib/wrapped/range";
import {
	librarySize,
	type Metrics,
	percentile,
	type Result,
	song,
	trackCount,
} from "./suite";

const { scenario, startedAt, videoId } = launch;
const metrics: Metrics = {};
const now = () => performance.now();
const frame = () =>
	new Promise<number>((resolve) => requestAnimationFrame(resolve));

function element<T extends HTMLElement = HTMLElement>(selector: string) {
	const node = document.querySelector<T>(selector);
	if (!node) throw new Error(`Missing ${selector}`);
	return node;
}

// A frame after observing the DOM change gives the WebView a paint opportunity.
async function rendered(label: string, ready: () => boolean) {
	const deadline =
		now() +
		(scenario === "online-search" || scenario === "home" ? 35000 : 10000);
	await frame();
	while (!ready()) {
		if (now() > deadline) throw new Error(`Timed out waiting for ${label}`);
		await frame();
	}
	await frame();
}

function typeInto(input: HTMLInputElement, text: string) {
	input.focus();
	// Bypass React's per-instance value tracker as native typing does.
	Object.getOwnPropertyDescriptor(
		HTMLInputElement.prototype,
		"value",
	)?.set?.call(input, text);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function library() {
	const playlists = Array.from({ length: librarySize }, (_, i) => ({
		id: `PLfixture${i}`,
		title: `Playlist ${i}`,
		subtitle: "Benchmark",
		thumbnail: null,
	}));
	const tracks = Array.from({ length: videoId ? 1 : trackCount }, (_, i) =>
		song(i),
	);
	if (videoId) tracks[0].id = videoId;
	const first = playlists[0];
	writeLibraryCache(playlists);
	// Seed storage without populating the session's in-memory view.
	if (
		!writeCache(PLAYLIST_CACHE_PREFIX + first.id, {
			...first,
			songs: tracks,
			complete: true,
			editable: false,
		} satisfies PlaylistView)
	)
		throw new Error("Failed to seed playlist");
	const nav = [
		...document.querySelectorAll<HTMLButtonElement>("aside nav button"),
	].find((button) => button.textContent === "Playlists");
	if (!nav) throw new Error("Missing Playlists navigation");
	const card = () =>
		[...document.querySelectorAll<HTMLButtonElement>("main button")].find(
			(button) => button.textContent?.startsWith(first.title),
		);
	const start = now();
	nav.click();
	await rendered("library", () => !!card());
	const open = now();
	card()?.click();
	await rendered(
		"playlist rows",
		() => !!document.querySelector(`main li[aria-setsize="${tracks.length}"]`),
	);
	if (scenario === "library") {
		metrics.libraryMs = open - start;
		metrics.playlistMs = now() - open;
	}
}

async function search() {
	element('button[aria-label="Search in playlist"]').click();
	await rendered(
		"playlist search",
		() => !!document.querySelector('input[placeholder="Search in playlist"]'),
	);
	const input = element<HTMLInputElement>(
		'input[placeholder="Search in playlist"]',
	);
	const query = song(trackCount - 1).title;
	const start = now();
	typeInto(input, query);
	await rendered(
		"matching track",
		() =>
			!!document
				.querySelector('main li[aria-setsize="1"]')
				?.textContent?.includes(query),
	);
	metrics.filterMs = now() - start;
	const clear = now();
	element('main button[aria-label="Clear search"]').click();
	await rendered(
		"unfiltered tracks",
		() => !!document.querySelector(`main li[aria-setsize="${trackCount}"]`),
	);
	metrics.clearMs = now() - clear;
}

async function scroll() {
	const viewport = element("main [data-slot=scroll-area-viewport]");
	const elapsed: number[] = [];
	const start = await frame();
	let last = start;
	do {
		viewport.scrollTop = (last - start) * 3;
		const next = await frame();
		elapsed.push(next - last);
		last = next;
	} while (last - start < 2000);
	if (
		viewport.scrollTop < 5000 ||
		document.querySelector('main li[data-index="0"]')
	)
		throw new Error("Playlist did not scroll");
	metrics.framesPerSecond = (elapsed.length * 1000) / (last - start);
	metrics.frameP95Ms = percentile(elapsed, 0.95);
	metrics.framesOver33MsPct =
		(elapsed.filter((n) => n > 1000 / 30).length * 100) / elapsed.length;
}

async function queue() {
	const selector = 'aside[aria-label="Queue"]:not([inert]) [data-index]';
	const start = now();
	element("[data-mini-queue]").click();
	await rendered("queue rows", () => !!document.querySelector(selector));
	metrics.openMs = now() - start;
	const contents = () =>
		[...document.querySelectorAll(selector)]
			.slice(1, 6)
			.map((row) => row.textContent)
			.join();
	const before = contents();
	const shuffle = now();
	element('button[aria-label="Shuffle queue"]').click();
	await rendered("shuffled tracks", () => contents() !== before);
	metrics.shuffleMs = now() - shuffle;
}

async function downloads() {
	const id = "fixture-download";
	const data = bytesToBase64(new Uint8Array(512 * 1024));
	const start = now();
	const token = await invoke<string>("download_begin", {
		songId: id,
		ext: "bin",
	});
	for (let i = 0; i < 2; i++) await invoke("download_append", { token, data });
	await invoke("download_finish", {
		token,
		metadata: { title: "Download", artist: "Fixture" },
	});
	const saved = now();
	const entries =
		await invoke<{ id: string; size: number }[]>("downloads_list");
	const listed = now();
	if (!entries.some((entry) => entry.id === id && entry.size === 1048576))
		throw new Error("Download not committed");
	await invoke("downloads_remove", { ids: [id] });
	metrics.writeMs = saved - start;
	metrics.listMs = listed - saved;
	metrics.removeMs = now() - listed;
}

async function wrapped() {
	const { makeRecap } = await import("@/lib/wrapped/recap");
	const range = wrappedRange("2024", "", "");
	if (!range?.start) throw new Error("Missing benchmark range");
	const start = range.start;
	const listens = Array.from({ length: 10000 }, (_, i) => {
		const { title, artist } = song(i % trackCount);
		return {
			at: start + i * 3000,
			title,
			trackName: title,
			credit: artist,
			artists: [{ name: artist }],
			album: `Album ${i % 240}`,
			durationSeconds: 180,
		};
	});
	const begin = now();
	const report = makeRecap(listens, range, [
		"overview",
		"songs",
		"artists",
		"albums",
		"habits",
		"repeat",
	]);
	metrics.recapMs = now() - begin;
	if (report.songs.length !== trackCount || report.total !== listens.length)
		throw new Error("Incomplete recap");
}

async function measure() {
	await rendered(
		"home shell",
		() =>
			!!document.querySelector('main input[role="combobox"]') &&
			!!document.querySelector("aside nav button"),
	);
	if (scenario === "startup") {
		metrics.launchToShellMs = Date.now() - startedAt;
		// Chromium can deliver paint entries just after the shell's first frame.
		await new Promise((resolve) => setTimeout(resolve, 200));
		const paint = performance.getEntriesByName("first-contentful-paint")[0];
		if (paint)
			metrics.launchToFcpMs =
				performance.timeOrigin + paint.startTime - startedAt;
		return;
	}
	if (scenario === "home") {
		await rendered("home recommendations", () => {
			if (
				document
					.querySelector("main")
					?.textContent?.includes("Recommendations unavailable")
			)
				throw new Error(
					"YouTube Music did not return signed-out recommendations",
				);
			return !!document.querySelector("main section h2");
		});
		metrics.launchToFeedMs = Date.now() - startedAt;
		return;
	}
	if (scenario === "online-search") {
		const input = element<HTMLInputElement>('main input[role="combobox"]');
		typeInto(input, "piano");
		await rendered(
			"query entry",
			() => !!document.querySelector('#search-suggestions [role="option"]'),
		);
		const start = now();
		element<HTMLFormElement>("main form").requestSubmit();
		await rendered("YouTube Music results", () => {
			const heading = document.querySelector("main h2")?.textContent;
			if (!heading?.startsWith('Results for "piano"')) return false;
			if (!/\([1-9]\d*\)/.test(heading))
				throw new Error("YouTube Music did not return search results");
			return true;
		});
		metrics.submitToResultsMs = now() - start;
		return;
	}
	if (scenario === "interaction") {
		const input = element<HTMLInputElement>('main input[role="combobox"]');
		const start = now();
		typeInto(input, "benchmark");
		await rendered(
			"search suggestion",
			() =>
				!!document
					.querySelector('#search-suggestions [role="option"]')
					?.textContent?.includes("benchmark"),
		);
		metrics.inputToResponseMs = now() - start;
		metrics.launchToInteractionMs = Date.now() - startedAt;
		return;
	}
	if (scenario === "downloads") return downloads();
	if (scenario === "wrapped") return wrapped();
	if (scenario === "idle") return sample();
	await library();
	if (scenario === "library") return;
	if (scenario === "search") return search();
	if (scenario === "scroll") return scroll();
	const { startPlayback, controls } = await import("./playback");
	const { media, timings } = await startPlayback(scenario === "stream");
	if (scenario === "controls") Object.assign(metrics, await controls(media));
	else if (scenario === "queue") await queue();
	else if (scenario === "playing") await sample(media);
	else Object.assign(metrics, timings);
}

async function sample(media?: HTMLVideoElement) {
	await new Promise((resolve) => setTimeout(resolve, 1000));
	const position = media?.currentTime ?? 0;
	const start = now();
	await invoke("benchmark_report", { result: null });
	if (media) {
		metrics.playbackProgressPct =
			(100000 * (media.currentTime - position)) / (now() - start);
		if (media.paused || metrics.playbackProgressPct < 90)
			throw new Error("Playback stopped or stalled during sampling");
	}
}

const report = (result: Result) => invoke("benchmark_report", { result });
void measure().then(
	() => report({ metrics }),
	(error) => report({ metrics, error: String(error) }),
);
