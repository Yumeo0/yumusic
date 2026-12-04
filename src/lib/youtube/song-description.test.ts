import { describe, expect, spyOn, test } from "bun:test";
import * as catalog from "@/lib/music/catalog";
import type { Song } from "@/lib/music/song";
import { applySongEnrichment } from "@/lib/music/song-enrichment";
import {
	createSongRowEnrichment,
	needsUploadCheck,
	rememberSongDescription,
} from "./song-description";
import * as trackMeta from "./track-meta";

function song(overrides: Partial<Song>): Song {
	return {
		id: "nMEG65kBDDk",
		title: "Some Song",
		artist: "Some Channel",
		thumbnail: "",
		...overrides,
	};
}

describe("needsUploadCheck", () => {
	test("flags dual-shaped titles without a verdict", () => {
		// The reupload case: "Artist - Song" reads as original/translation.
		expect(
			needsUploadCheck(song({ title: "かめりあ - Towards the Horizon" })),
		).toBe(true);
		expect(
			needsUploadCheck(song({ title: "本能スピード - Instinctive Speed" })),
		).toBe(true);
		expect(needsUploadCheck(song({ title: "夜駆け / Night Run" }))).toBe(true);
	});

	test("plain single-language titles don't need a check", () => {
		expect(needsUploadCheck(song({ title: "Lemon" }))).toBe(false);
		expect(needsUploadCheck(song({ title: "Da Tweekaz - Moana" }))).toBe(false);
		expect(needsUploadCheck(song({ title: "" }))).toBe(false);
	});

	test("a recorded verdict skips the check", () => {
		const title = "かめりあ - Towards the Horizon";
		expect(needsUploadCheck(song({ title, upload: true }))).toBe(false);
		expect(needsUploadCheck(song({ title, upload: false }))).toBe(false);
	});
});

test("progressive batches share in-flight work for the same video", async () => {
	const id = "Enrichment1";
	const description = "Background credits";
	const lookup = spyOn(catalog, "lookupCatalogTracks").mockResolvedValue([]);
	rememberSongDescription(id, description);
	const delivered = Promise.withResolvers<void>();
	const updates: unknown[] = [];
	const enrichment = createSongRowEnrichment((videoId, patch) => {
		updates.push([videoId, patch]);
		delivered.resolve();
	});
	try {
		enrichment.add([song({ id, thumbnail: "first" })]);
		enrichment.add([song({ id, thumbnail: "second" })]);
		await delivered.promise;
		await Promise.resolve();
		expect(lookup).toHaveBeenCalledTimes(1);
		expect(updates).toEqual([[id, { description }]]);
		// A later section can introduce another row after the patch was applied.
		enrichment.add([song({ id, thumbnail: "later" })]);
		expect(updates).toEqual([
			[id, { description }],
			[id, { description }],
		]);
		expect(lookup).toHaveBeenCalledTimes(1);
	} finally {
		enrichment.cancel();
		lookup.mockRestore();
	}
});

test("verified titles and ordered credits skip description and upload fallbacks", async () => {
	const id = "Enrichment2";
	const otherId = "Enrichment3";
	const channel = "UC1111111111111111111111";
	const original = song({ id, title: "かめりあ - Towards the Horizon" });
	const title = "本能スピード - Instinctive Speed";
	rememberSongDescription(id, "Title: Outdated Description Title");
	const lookup = spyOn(catalog, "lookupCatalogTracks").mockResolvedValue([
		{
			videoId: id,
			title,
			artistCredit: "Singer, Guest",
			metadataVersion: catalog.CATALOG_METADATA_VERSION,
			upload: false,
			credits: [{ name: "Singer", youtubeId: channel }, { name: "Guest" }],
		},
	]);
	const checkUpload = spyOn(trackMeta, "getTrackQueueMeta").mockResolvedValue(
		null,
	);
	const delivered = Promise.withResolvers<Song>();
	const updates: Song[] = [];
	const enrichment = createSongRowEnrichment((_id, patch) => {
		const enriched = applySongEnrichment(original, patch);
		updates.push(enriched);
		delivered.resolve(enriched);
	});
	try {
		enrichment.add([original, song({ id: otherId })]);
		expect(await delivered.promise).toMatchObject({
			title,
			artist: "Singer, Guest",
			artistId: channel,
			artists: [{ name: "Singer", id: channel }, { name: "Guest" }],
			upload: false,
		});
		await Promise.resolve();
		expect(updates).toHaveLength(1);
		expect(lookup).toHaveBeenCalledWith(
			{ videoIds: [id, otherId] },
			expect.any(AbortSignal),
		);
		expect(checkUpload).not.toHaveBeenCalled();
	} finally {
		enrichment.cancel();
		checkUpload.mockRestore();
		lookup.mockRestore();
	}
});
