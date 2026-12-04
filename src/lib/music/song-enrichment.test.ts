import { expect, test } from "bun:test";
import { CATALOG_METADATA_VERSION } from "./catalog-policy";
import type { Song } from "./song";
import {
	applySongEnrichment,
	catalogSongEnrichment,
	knownSongArtistChannel,
} from "./song-enrichment";

const hoyoChannel = "UCJ4yjqc1XuGgiE35NsSSkYA";
const primaryChannel = "UCtRlMZIFYt3BOq31t0xvq8g";
const song: Song = {
	id: "lQJQvEsVfZ0",
	title: "1% Battery Girl",
	artist: "Sān-Z",
	artistId: primaryChannel,
	artists: [{ name: "HOYO-MiX", id: hoyoChannel }],
	thumbnail: "",
};
const track = {
	videoId: song.id,
	title: song.title,
	artistCredit: "Sān-Z, HOYO-MiX, ChiliChill",
	metadataVersion: CATALOG_METADATA_VERSION,
	credits: [{ name: "Sān-Z" }, { name: "HOYO-MiX" }, { name: "ChiliChill" }],
};

test("catalog credits reuse channel IDs that are already on the song", () => {
	const described = applySongEnrichment(song, catalogSongEnrichment(track));
	expect(described.artists).toEqual([
		{ name: "Sān-Z", id: primaryChannel },
		{ name: "HOYO-MiX", id: hoyoChannel },
		{ name: "ChiliChill", id: undefined },
	]);
});

test("manual corrections keep their own channel choices", () => {
	const chiliChannel = "UCNj0oxvhd8OqRrZcUbCerYg";
	const described = applySongEnrichment(
		song,
		catalogSongEnrichment({
			...track,
			editedAt: "2026-12-04T20:00:00Z",
			credits: [
				...track.credits.slice(0, 2),
				{ name: "ChiliChill", youtubeId: chiliChannel, role: "featured" },
			],
		}),
	);
	expect(
		described.artists?.find(({ name }) => name === "HOYO-MiX")?.id,
	).toBeUndefined();
	expect(described.artists?.find(({ name }) => name === "ChiliChill")).toEqual({
		name: "ChiliChill",
		id: chiliChannel,
		role: "featured",
	});
});

test("a description credit can fill a channel when the song gives one answer", () => {
	const described = {
		...song,
		artists: [],
		creditIds: [{ name: "HOYO-MiX", id: hoyoChannel }],
	};
	expect(knownSongArtistChannel(described, "hoyo-mix")).toBe(hoyoChannel);
	expect(
		knownSongArtistChannel(
			{ ...described, artists: [{ name: "HOYO-MiX", id: primaryChannel }] },
			"HOYO-MiX",
		),
	).toBeUndefined();
});
