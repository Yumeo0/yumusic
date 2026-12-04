import { expect, test } from "bun:test";
import { catalogCreditChannel } from "./catalog";
import { unresolvedCatalogArtistChannel } from "./catalog-policy";

const directId = "UC0123456789012345678901";
const official = {
	youtube_id: "UC0123456789012345678902",
	name: "みきまりあ",
	verified_at: "2026-12-01T00:00:00Z",
	alternative_names: ["Miki Maria"],
	alternative_names_override: null,
};
const topic = {
	...official,
	youtube_id: "UC0123456789012345678903",
	name: "Maria Miki",
	alternative_names: [],
};

test("a saved song channel takes precedence over an artist mapping", () => {
	expect(catalogCreditChannel("Miki Maria", directId, [official])).toBe(
		directId,
	);
});

test("song credits reuse a verified channel for the same catalog artist", () => {
	expect(catalogCreditChannel("Miki Maria", null, [official])).toBe(
		official.youtube_id,
	);
	expect(
		catalogCreditChannel("Miki Maria", null, [
			{ ...official, verified_at: null },
		]),
	).toBeUndefined();
});

test("multiple verified channels require a unique match to the credited name or alias", () => {
	expect(catalogCreditChannel(" MIKI MARIA ", null, [topic, official])).toBe(
		official.youtube_id,
	);
	expect(
		catalogCreditChannel("Different Name", null, [topic, official]),
	).toBeUndefined();
	expect(
		catalogCreditChannel("Miki Maria", null, [
			{ ...topic, alternative_names: ["Miki Maria"] },
			official,
		]),
	).toBeUndefined();
	expect(
		catalogCreditChannel("Miki Maria", null, [
			{ ...official, alternative_names_override: [] },
			topic,
		]),
	).toBeUndefined();
});

test("a missing channel can be discovered once per artist check window", () => {
	const artist = {
		musicbrainz_id: "3360de99-2f4b-45d0-9c5c-b6cfb43e5edf",
		youtube_checked_at: null,
		music_catalog_artist_channels: [],
	};
	expect(unresolvedCatalogArtistChannel(null, artist)).toBe(
		artist.musicbrainz_id,
	);
	expect(unresolvedCatalogArtistChannel(directId, artist)).toBeUndefined();
	const checked = new Date().toISOString();
	expect(
		unresolvedCatalogArtistChannel(null, {
			...artist,
			youtube_checked_at: checked,
		}),
	).toBeUndefined();
	expect(
		unresolvedCatalogArtistChannel(null, {
			...artist,
			music_catalog_artist_channels: [{ verified_at: checked }],
		}),
	).toBeUndefined();
});
