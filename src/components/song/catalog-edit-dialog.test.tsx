import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CATALOG_METADATA_VERSION } from "@/lib/music/catalog";
import { normalizeCatalogNameEntries } from "@/lib/music/catalog-aliases";
import { deriveSongTitleMetadata } from "@/lib/music/song-title-metadata";
import { artistDraft, channelIdFromInput } from "./artist-edit-dialog";
import {
	CatalogAliasDetails,
	CatalogLanguageSelect,
} from "./catalog-alias-field";
import { songDraft } from "./catalog-edit-dialog";

const song = {
	id: "zAmCpX9rmzE",
	title: "本能スピード - Instinctive Speed (feat. Aya)",
	artist: "Nina",
	artistId: "UCFuipONWugAXoz4eqzuaN3A",
	creditIds: [{ name: "Aya", id: "UCU2P3WIPJ7TddZYDZ6SA9tA" }],
	thumbnail: "",
};

test("a local song opens with a clean bilingual title, linked artists and roles", () => {
	const draft = songDraft(song);
	expect(draft.title).toBe("本能スピード");
	expect(draft.titleLanguage).toBe("ja");
	expect(normalizeCatalogNameEntries(draft.entries)).toEqual([
		{ type: "translation", value: "Instinctive Speed" },
	]);
	expect(draft.credits.map(({ role, channelId }) => [role, channelId])).toEqual(
		[
			["primary", song.artistId],
			["featured", song.creditIds[0].id],
		],
	);
});

test("automatic bilingual titles appear once and inherited IDs stay out of song overrides", () => {
	const draft = songDraft(song, undefined, {
		videoId: song.id,
		title: song.title,
		artistCredit: song.artist,
		metadataVersion: CATALOG_METADATA_VERSION,
		titleMetadata: deriveSongTitleMetadata(
			song.title,
			song.title,
			song.artist,
			false,
			200000,
		),
		alternativeTitleEntries: [
			{ type: "original", value: "本能スピード" },
			{ type: "translation", value: "Instinctive Speed", language: "en" },
		],
		credits: [
			{
				name: "Nina",
				youtubeId: song.artistId,
				channelFromArtist: true,
				musicbrainzId: "85188b12-0c2a-4879-a98d-fa0f6efb4e89",
			},
			{
				name: "Aya",
				youtubeId: song.creditIds[0].id,
				musicbrainzIdFromChannel: true,
				musicbrainzId: "85188b12-0c2a-4879-a98d-fa0f6efb4e89",
			},
		],
	});
	expect(draft.title).toBe("本能スピード");
	expect(normalizeCatalogNameEntries(draft.entries)).toEqual([
		{ type: "translation", value: "Instinctive Speed", language: "en" },
	]);
	expect(draft.credits.map(({ role }) => role)).toEqual([
		"primary",
		"additional",
	]);
	expect(draft.credits[0].channelId).toBeUndefined();
	expect(draft.credits[1].artistMbid).toBeUndefined();
});

test("artist drafts merge legacy and MusicBrainz aliases and respect a published removal", () => {
	const initial = {
		name: "花",
		musicbrainzAliases: [
			{ name: "Hana", type: "Artist name" as const, locale: "ja-Latn" },
		],
	};
	const draft = artistDraft({
		...initial,
		alternativeNames: ["Hana", "Flower"],
		alternativeNameEntries: [
			{ value: "Flower", type: "translation", language: "en" },
		],
	});
	expect(normalizeCatalogNameEntries(draft.entries)).toEqual([
		{ value: "Flower", type: "translation", language: "en" },
		{ value: "Hana", type: "romanization", language: "ja-Latn" },
	]);
	expect(
		artistDraft({
			...initial,
			editedAt: "2026-12-01T10:00:00Z",
			alternativeNameEntries: [],
		}).entries,
	).toEqual([]);
	expect(
		channelIdFromInput(
			`https://music.youtube.com/channel/${song.artistId}?si=test`,
		),
	).toBe(song.artistId);
});

test("custom language tags stay editable and the admin summary deduplicates legacy names", () => {
	const html = renderToStaticMarkup(
		<CatalogLanguageSelect onChange={() => undefined} value="pt-BR" />,
	);
	expect(html).toContain('value="pt-BR"');
	expect(html).toContain('aria-label="Language code"');
	const badges = renderToStaticMarkup(
		<CatalogAliasDetails
			entries={[{ type: "translation", value: "Flower", language: "en" }]}
			values={["Flower"]}
		/>,
	);
	expect(badges.match(/Flower/g)).toHaveLength(1);
	expect(badges).toContain("Translation · English");
});
