import { expect, test } from "bun:test";
import {
	catalogEntryValues,
	formatCatalogLanguage,
	inferLanguageFromScript,
	MAX_CATALOG_ALIASES,
	mergeCatalogNameEntries,
	musicBrainzAliasesToNameEntries,
	normalizeCatalogLanguage,
	normalizeCatalogNameEntries,
	readCatalogNameEntries,
} from "./catalog-aliases";
import { readCatalogArtistSnapshot } from "./catalog-submission";

test("language codes preserve script and region while script inference stays conservative", () => {
	for (const [code, expected] of [
		[" ja_LATN ", "ja-Latn"],
		["ZH_hant_tw", "zh-Hant-TW"],
		["pt_br", "pt-BR"],
		["es-419", "es-419"],
	]) {
		expect(normalizeCatalogLanguage(code)).toBe(expected);
	}
	for (const invalid of [
		null,
		2,
		"e",
		"english",
		"en--US",
		"ja JP",
		"en-123456789",
		"en-us-ca-fr-ja",
	])
		expect(normalizeCatalogLanguage(invalid)).toBeUndefined();
	expect(formatCatalogLanguage("ja")).toBe("Japanese");
	expect(formatCatalogLanguage("!")).toBe("!");
	expect(inferLanguageFromScript("初音ミク")).toBe("ja");
	expect(inferLanguageFromScript("あ")).toBe("ja");
	expect(inferLanguageFromScript("한글")).toBe("ko");
	expect(inferLanguageFromScript("ไทย")).toBe("th");
	for (const text of ["漢字", "Hello", "Я", "한글あ", ""])
		expect(inferLanguageFromScript(text)).toBeUndefined();
});

test("normalization merges duplicates without losing type, primary status or language", () => {
	const entries = normalizeCatalogNameEntries(
		[
			{ value: " SONG ", type: "alias" },
			{ value: " ", type: "alias" },
			{ value: " Cafe\u0301 ", type: "alias", primary: true },
			{ value: "CAFÉ", type: "translation", language: "fr_ca" },
			{ value: "x".repeat(513), type: "alias" },
			{ value: "🎵".repeat(512), type: "alias" },
		],
		"song",
	);
	expect(entries).toEqual([
		{ value: "Café", type: "translation", language: "fr-CA", primary: true },
		{ value: "🎵".repeat(512), type: "alias" },
	]);
	const merged = mergeCatalogNameEntries(
		[entries, [{ value: "café", type: "alias", language: "en" }]],
		["Song", "Café", "Bonus"],
		"Song",
	);
	expect(catalogEntryValues(merged)).toEqual([
		"Café",
		"🎵".repeat(512),
		"Bonus",
	]);
	expect(merged[0]).toEqual(entries[0]);
	expect(merged[2].type).toBe("alias");
	expect(
		mergeCatalogNameEntries(
			[],
			Array.from({ length: 50 }, (_, i) => String(i)),
		),
	).toHaveLength(MAX_CATALOG_ALIASES);
});

test("structured name validators reject malformed or inappropriate entries", () => {
	const legal = { value: "Name", type: "legal" } as const;
	expect(readCatalogNameEntries([legal], "title")).toBeUndefined();
	expect(readCatalogNameEntries([legal], "artist")).toEqual([legal]);
	for (const item of [
		null,
		"Name",
		{},
		{ ...legal, value: " " },
		{ ...legal, type: "nickname" },
		{ ...legal, primary: false },
		{ ...legal, language: "!" },
	]) {
		expect(readCatalogNameEntries([legal, item], "artist")).toBeUndefined();
	}
	expect(
		readCatalogNameEntries(Array(33).fill(legal), "artist"),
	).toBeUndefined();
	const artist = {
		youtubeId: "UC0123456789012345678901",
		name: "Person",
		nameType: "translation",
		nameLanguage: "en_us",
		alternativeNames: [],
		alternativeNameEntries: [legal],
	};
	expect(readCatalogArtistSnapshot(artist)).toMatchObject({
		...artist,
		nameLanguage: "en-US",
	});
	expect(
		readCatalogArtistSnapshot({ ...artist, nameType: "other" }),
	).toBeUndefined();
	expect(
		readCatalogArtistSnapshot({ ...artist, nameLanguage: 5 }),
	).toBeUndefined();
	expect(
		readCatalogArtistSnapshot({ ...artist, alternativeNameEntries: [{}] }),
	).toBeUndefined();
});

test("MusicBrainz conversion keeps locale and billing distinctions, excluding search hints", () => {
	expect(
		musicBrainzAliasesToNameEntries(
			[
				{ name: "Ignore", type: "Search hint" },
				{ name: "Legal", type: "Legal name" },
				{ name: "Hana", type: "Artist name", locale: "ja_Latn", primary: true },
				{ name: "Flower", type: null, locale: "en" },
				{ name: "花子", type: null },
			],
			"artist",
			"花",
		),
	).toEqual([
		{ value: "Legal", type: "legal" },
		{ value: "Hana", type: "romanization", language: "ja-Latn", primary: true },
		{ value: "Flower", type: "translation", language: "en" },
		{ value: "花子", type: "alias" },
	]);
	expect(
		musicBrainzAliasesToNameEntries(
			[{ name: "花", type: "Recording name", locale: "ja" }],
			"title",
			"Flower",
		),
	).toEqual([{ value: "花", type: "original", language: "ja" }]);
});
