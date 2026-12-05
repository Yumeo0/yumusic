import { expect, spyOn, test } from "bun:test";
import * as catalog from "./catalog";
import { CATALOG_METADATA_VERSION } from "./catalog-policy";
import type { Song } from "./song";
import {
	applySongEnrichment,
	catalogSongEnrichment,
	knownSongArtistChannel,
	lookupSongArtistMusicBrainzIds,
	resolveCatalogSongArtists,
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

test("Nakuru's cataloged and uncataloged songs reuse the verified channel identity", async () => {
	const nakuru = "439f95cd-0799-4090-b6e3-f2a9fa331fcb";
	const official = "UCFuipONWugAXoz4eqzuaN3A";
	const topic = "UCQHCHIoeu0FRJTJNMG2_Ezw";
	const raw: Song = {
		...song,
		id: "zAmCpX9rmzE",
		title: "INTERNET YAMERO",
		artist: "Nakuru Aitsuki",
		artistId: official,
		artists: [{ name: "Nakuru Aitsuki", id: official }],
	};
	const saved = {
		...raw,
		id: "tLfXkvQ-ZDg",
		artist: "藍月なくる",
		artistId: topic,
		artists: [{ name: "藍月なくる", id: topic }],
	};
	const tracks = spyOn(catalog, "getCatalogTrack").mockImplementation(
		async (id) =>
			id === saved.id
				? {
						videoId: id,
						title: "美人局",
						artistCredit: saved.artist,
						credits: [{ name: saved.artist, youtubeId: topic }],
					}
				: null,
	);
	const artists = spyOn(catalog, "lookupCatalogArtists").mockImplementation(
		async ({ channelIds = [] }) =>
			channelIds.map((channelId) => ({
				channelId,
				name: "藍月なくる",
				alternativeNames: ["Aitsuki Nakuru", "Nakuru Aitsuki"],
				musicbrainzId: nakuru,
				verifiedAt: new Date().toISOString(),
			})),
	);
	try {
		expect((await resolveCatalogSongArtists(raw)).artists).toEqual([
			{
				name: raw.artist,
				id: official,
				musicbrainzId: nakuru,
				canonicalName: "藍月なくる",
				alternativeNames: ["Aitsuki Nakuru", "Nakuru Aitsuki"],
			},
		]);
		expect(tracks).not.toHaveBeenCalled();
		expect(await lookupSongArtistMusicBrainzIds(raw)).toEqual([nakuru]);
		expect(await lookupSongArtistMusicBrainzIds(saved)).toEqual([nakuru]);
		expect(await lookupSongArtistMusicBrainzIds(raw, "BrowseSong1")).toEqual(
			[],
		);
		artists.mockResolvedValue([{ channelId: official, musicbrainzId: nakuru }]);
		expect(await lookupSongArtistMusicBrainzIds(raw)).toEqual([]);
	} finally {
		tracks.mockRestore();
		artists.mockRestore();
	}
});
