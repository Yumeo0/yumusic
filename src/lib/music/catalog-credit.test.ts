import { expect, test } from "bun:test";
import { catalogCreditChannel } from "./catalog";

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
