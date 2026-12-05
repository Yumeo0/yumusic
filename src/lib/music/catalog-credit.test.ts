import { expect, test } from "bun:test";
import { catalogCreditAliases, catalogCreditChannel } from "./catalog";
import { inheritedCorrectionCreditChannel } from "./catalog-moderation";
import {
	releaseCreditCheckKey,
	uncheckedReleaseCredit,
	unresolvedCatalogArtistChannel,
} from "./catalog-policy";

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

test("the correction form shows Aiobahn's inherited channel for the selected MusicBrainz artist", () => {
	const musicbrainzId = "85188b12-0c2a-4879-a98d-fa0f6efb4e89";
	const youtubeId = "UCU2P3WIPJ7TddZYDZ6SA9tA";
	const credit = {
		name: "Aiobahn",
		artistMbid: `https://musicbrainz.org/artist/${musicbrainzId}`,
	};
	const known = {
		name: credit.name,
		musicbrainzId,
		youtubeId,
		channelFromArtist: true,
	};
	expect(inheritedCorrectionCreditChannel(credit, [known])).toBe(youtubeId);
	expect(
		inheritedCorrectionCreditChannel({ ...credit, channelId: directId }, [
			known,
		]),
	).toBeUndefined();
	expect(
		inheritedCorrectionCreditChannel({ ...credit, artistMbid: "" }, [known]),
	).toBeUndefined();
	expect(
		inheritedCorrectionCreditChannel(credit, [
			{ ...known, channelFromArtist: false },
		]),
	).toBeUndefined();
	const multiple = [
		known,
		{ ...known, name: "Aiobahn - Topic", youtubeId: topic.youtube_id },
	];
	expect(inheritedCorrectionCreditChannel(credit, multiple)).toBe(youtubeId);
	expect(
		inheritedCorrectionCreditChannel(
			{ ...credit, name: "Other billing" },
			multiple,
		),
	).toBeUndefined();
});

test("song credits carry the same display names from their shared artist identity", () => {
	const artist = {
		name: "Hatsune Miku",
		musicbrainz_id: "130d679a-9a92-4373-8348-0800b6b93a30",
		youtube_checked_at: null,
		alternative_names: ["初音ミク", "Miku Hatsune"],
		music_catalog_artist_channels: [],
	};
	expect(catalogCreditAliases(artist)).toEqual(["初音ミク", "Miku Hatsune"]);
	const linked = {
		...artist,
		music_catalog_artist_channels: [
			{ ...official, alternative_names_override: ["Miku"] },
			{ ...topic, alternative_names: ["Hatsune Miku – Thema", "初音未来"] },
		],
	};
	expect(catalogCreditAliases(linked)).toEqual(catalogCreditAliases(artist));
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

test("an artist without a verified mapping can be checked for channels and aliases", () => {
	const artist = {
		musicbrainz_id: "3360de99-2f4b-45d0-9c5c-b6cfb43e5edf",
		youtube_checked_at: null,
		youtube_check_version: null,
		music_catalog_artist_channels: [],
	};
	expect(unresolvedCatalogArtistChannel(artist)).toBe(artist.musicbrainz_id);
	const checked = new Date().toISOString();
	expect(
		unresolvedCatalogArtistChannel({ ...artist, youtube_checked_at: checked }),
	).toBe(artist.musicbrainz_id);
	expect(
		unresolvedCatalogArtistChannel({
			...artist,
			youtube_checked_at: checked,
			youtube_check_version: 1,
		}),
	).toBeUndefined();
	expect(
		unresolvedCatalogArtistChannel({
			...artist,
			music_catalog_artist_channels: [{ verified_at: checked }],
		}),
	).toBeUndefined();
});

test("old misses for qualified credits are retried without reopening ordinary misses", () => {
	const oldChecks = ["kahocafromemptyoldcity", "crywolf"];
	const qualified = "kahoca from Empty old City";
	expect(uncheckedReleaseCredit(qualified, null, null, oldChecks)).toBe(true);
	expect(uncheckedReleaseCredit("Crywolf", null, null, oldChecks)).toBe(false);
	expect(
		uncheckedReleaseCredit(qualified, null, null, [
			...oldChecks,
			releaseCreditCheckKey(qualified),
		]),
	).toBe(false);
});
