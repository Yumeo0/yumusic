import { expect, mock, test } from "bun:test";
import { createPlaylistSearch } from "./playlist-search";
import type { Song } from "./song";

const song: Song = {
	id: "SearchRow01",
	title: "夜空 (Official Video)",
	alternativeTitles: ["Night Sky"],
	artist: "The Trio",
	artists: [
		{ name: "Singer", canonicalName: "Lead Vocal", alternativeNames: ["Sol"] },
		{ name: "Guest" },
	],
	thumbnail: "",
};

test("playlist search checks individual titles and credits before formatting", () => {
	const display = mock(() => "夜空 (feat. Guest)");
	const matches = createPlaylistSearch(display);
	for (const text of [
		"official",
		"night sky",
		"trio",
		"singer",
		"lead vocal",
		"sol",
		"guest",
	])
		expect(matches(song, text)).toBe(true);
	expect(display).not.toHaveBeenCalled();
	expect(matches(song, "trio night")).toBe(false);
	expect(matches(song, "夜空 (feat.")).toBe(true);
	expect(matches(song, "feat. guest")).toBe(true);
	expect(display).toHaveBeenCalledTimes(1);
});

test("replaced rows and new display settings get their own search text", () => {
	const matches = createPlaylistSearch((row) => row.title);
	const edited = { ...song, title: "Corrected" };
	expect(matches(song, "corrected")).toBe(false);
	expect(matches(edited, "corrected")).toBe(true);
	expect(matches(edited, "official")).toBe(false);
	expect(matches(song, "official")).toBe(true);
	const translated = createPlaylistSearch(() => "Starry Sky");
	expect(translated(song, "starry")).toBe(true);
	expect(matches(song, "starry")).toBe(false);
});
