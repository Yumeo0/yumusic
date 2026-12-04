import { expect, test } from "bun:test";
import { chapterSettleTarget } from "./use-wrapped-chapter-scroll";

const chapters = [
	{ index: 0, start: 0, end: 0 },
	{ index: 1, start: 600, end: 1_000 },
	{ index: 2, start: 1_600, end: 1_600 },
	{ index: 3, start: 2_200, end: 2_225 },
];

test("positions between chapters snap all the way to the nearest screen", () => {
	expect(chapterSettleTarget(260, chapters)).toEqual({ index: 0, top: 0 });
	expect(chapterSettleTarget(340, chapters)).toEqual({ index: 1, top: 600 });
	expect(chapterSettleTarget(1_260, chapters)).toEqual({
		index: 1,
		top: 1_000,
	});
	expect(chapterSettleTarget(1_340, chapters)).toEqual({
		index: 2,
		top: 1_600,
	});
});

test("tall chapters and the final screen can still be scrolled to their bottom", () => {
	expect(chapterSettleTarget(820, chapters)).toEqual({ index: 1, top: 820 });
	expect(chapterSettleTarget(2_225, chapters)).toEqual({
		index: 3,
		top: 2_225,
	});
});
