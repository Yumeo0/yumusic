import { expect, test } from "bun:test";
import { displayArtistName } from "../utils/title";
import { CATALOG_METADATA_VERSION } from "./catalog-policy";
import {
	deriveSongTitleMetadata,
	songDisplayArtist,
	songDisplayTitle,
} from "./song-title-metadata";

test("catalog title and artist aliases follow the three language modes", () => {
	const title = "本能スピード";
	const sourceTitle = "本能スピード (feat. 初音ミク)";
	const metadata = deriveSongTitleMetadata(
		sourceTitle,
		sourceTitle,
		"Artist",
		false,
		120_000,
	);
	const song = {
		id: "lQJQvEsVfZ0",
		title,
		artist: "Artist",
		thumbnail: "",
		catalogMetadataVersion: CATALOG_METADATA_VERSION,
		alternativeTitles: ["本能速度", "Instinctive Speed"],
		artists: [
			{ name: "Artist" },
			{
				name: "初音ミク",
				id: "UCR29q3hGlpPRDrR1bk_8XqQ",
				role: "featured" as const,
				alternativeNames: ["Hatsune Miku", "初音未来"],
			},
		],
		titleMetadata: metadata,
	};
	expect(
		songDisplayTitle(
			title,
			"original",
			true,
			song.artist,
			false,
			metadata,
			song,
		),
	).toBe("本能スピード (feat. 初音ミク)");
	expect(
		songDisplayTitle(
			title,
			"translation",
			true,
			song.artist,
			false,
			metadata,
			song,
		),
	).toBe("Instinctive Speed (feat. Hatsune Miku)");
	expect(
		songDisplayTitle(title, "both", true, song.artist, false, metadata, song),
	).toBe("本能スピード / Instinctive Speed (feat. 初音ミク / Hatsune Miku)");
	expect(songDisplayArtist(song, "both")).toBe(
		"Artist, 初音ミク / Hatsune Miku",
	);
});

test("existing dual-language titles take precedence and edited titles use catalog aliases", () => {
	const title = "本能スピード - Instinctive Speed";
	const metadata = deriveSongTitleMetadata(
		title,
		title,
		"Artist",
		false,
		120_000,
	);
	const alias = { alternativeTitles: ["Speed of Instinct"] };
	expect(
		songDisplayTitle(title, "both", true, "Artist", false, metadata, alias),
	).toBe(title);
	expect(
		songDisplayTitle(
			title,
			"translation",
			true,
			"Artist",
			false,
			undefined,
			alias,
		),
	).toBe("Instinctive Speed");
	expect(
		songDisplayTitle(
			"本能スピード",
			"translation",
			true,
			"Artist",
			false,
			metadata,
			{
				...alias,
				catalogEditedAt: "2026-12-05T00:00:00Z",
			},
		),
	).toBe("Speed of Instinct");
});

test("artist aliases can pair either ordering and skip same-script nicknames", () => {
	expect(
		displayArtistName("Hatsune Miku - Topic", "original", ["初音ミク"]),
	).toBe("初音ミク");
	expect(
		displayArtistName("沙花叉クロヱ", "both", ["クロヱ", "Sakamata Chloe"]),
	).toBe("沙花叉クロヱ / Sakamata Chloe");
	expect(displayArtistName("Bliss", "translation", ["Bliss Project"])).toBe(
		"Bliss",
	);
	expect(
		displayArtistName("初音ミク", "translation", ["123", "Hatsune Miku"]),
	).toBe("Hatsune Miku");
});

test("the shared Nakuru name is consistent across credited spellings and display modes", () => {
	const profile = {
		canonicalName: "藍月なくる",
		alternativeNames: ["Aitsuki Nakuru", "Nakuru Aitsuki"],
		musicbrainzId: "439f95cd-0799-4090-b6e3-f2a9fa331fcb",
	};
	const metadata = deriveSongTitleMetadata(
		"Song (feat. 藍月なくる)",
		"Song (feat. 藍月なくる)",
		"Guest performer",
		false,
		120_000,
	);
	for (const name of ["Aitsuki Nakuru", "Nakuru Aitsuki", "藍月なくる"]) {
		const song = {
			id: "zAmCpX9rmzE",
			title: "Song",
			artist: name,
			thumbnail: "",
			catalogMetadataVersion: CATALOG_METADATA_VERSION,
			artists: [{ name, ...profile }],
		};
		expect(songDisplayArtist(song, "original")).toBe("藍月なくる");
		expect(songDisplayArtist(song, "translation")).toBe("Aitsuki Nakuru");
		expect(songDisplayArtist(song, "both")).toBe("藍月なくる / Aitsuki Nakuru");
		expect(
			songDisplayTitle(
				"Song",
				"translation",
				true,
				song.artist,
				false,
				metadata,
				song,
			),
		).toBe("Song (feat. Aitsuki Nakuru)");
	}
});
