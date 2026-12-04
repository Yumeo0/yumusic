import { expect, test } from "bun:test";
import { releaseEras } from "./release-eras";

test("the release shelf shows the strongest decades in date order and counts the rest", () => {
	const eras = releaseEras(
		{
			classified: 100,
			unavailable: false,
			decades: [
				{ label: "2020s", count: 40 },
				{ label: "1990s", count: 27 },
				{ label: "2000s", count: 13 },
				{ label: "2010s", count: 12 },
				{ label: "1980s", count: 8 },
			],
			years: [
				{ year: 2023, count: 40 },
				{ year: 1995, count: 27 },
				{ year: 2005, count: 13 },
				{ year: 2015, count: 12 },
				{ year: 1988, count: 8 },
			],
			trackIds: [],
			oldest: { title: "First Release", year: 1988 },
			newest: undefined,
		},
		2026,
	);
	expect(eras?.age).toBe(22);
	expect(eras?.sleeves.map(({ label }) => label)).toEqual([
		"1990s",
		"2000s",
		"2010s",
		"2020s",
	]);
	expect(eras?.caption).toContain("2021–2025");
	expect(eras?.otherPlays).toBe(8);
	expect(eras?.oldest?.title).toBe("First Release");
});

test("listening age can come from a five-year window across two decades", () => {
	const eras = releaseEras(
		{
			classified: 29,
			unavailable: false,
			decades: [
				{ label: "1990s", count: 5 },
				{ label: "2000s", count: 10 },
				{ label: "2010s", count: 14 },
			],
			years: [
				{ year: 1998, count: 5 },
				{ year: 2002, count: 10 },
				{ year: 2016, count: 14 },
			],
			trackIds: [],
			oldest: undefined,
			newest: undefined,
		},
		2026,
	);
	expect(eras?.age).toBe(45);
	expect(eras?.caption).toContain("1998–2002");
});
