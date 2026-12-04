import { expect, test } from "bun:test";
import {
	chapterSettleTarget,
	chapterSwipeRange,
	chapterSwipeTarget,
} from "./use-wrapped-chapter-scroll";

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

test("short swipes snap to the adjacent chapter and fast flicks cannot skip it", () => {
	const [opening, tall, chapter, last] = chapters;
	const firstRange = chapterSwipeRange(opening, 0, null, tall);
	const middleRange = chapterSwipeRange(chapter, 1_600, tall, last);
	expect(chapterSwipeTarget(35, 0, opening, firstRange)).toEqual({
		index: 1,
		top: 600,
	});
	expect(chapterSwipeTarget(3_000, 0, opening, firstRange)).toEqual({
		index: 1,
		top: 600,
	});
	expect(chapterSwipeTarget(1_565, 1_600, chapter, middleRange)).toEqual({
		index: 1,
		top: 1_000,
	});
	expect(chapterSwipeTarget(1_592, 1_600, chapter, middleRange)).toEqual({
		index: 2,
		top: 1_600,
	});
});

test("a swipe scrolls tall content first and advances from its edge", () => {
	const [opening, tall, chapter, last] = chapters;
	const tallRange = chapterSwipeRange(tall, 600, opening, chapter);
	const bottomRange = chapterSwipeRange(tall, 1_000, opening, chapter);
	const lastRange = chapterSwipeRange(last, 2_225, chapter, null);
	expect(chapterSwipeTarget(870, 600, tall, tallRange)).toEqual({
		index: 1,
		top: 870,
	});
	expect(chapterSwipeTarget(2_000, 600, tall, tallRange)).toEqual({
		index: 1,
		top: 1_000,
	});
	expect(chapterSwipeTarget(1_040, 1_000, tall, bottomRange)).toEqual({
		index: 2,
		top: 1_600,
	});
	expect(chapterSwipeTarget(3_000, 2_225, last, lastRange)).toEqual({
		index: 3,
		top: 2_225,
	});
});

test("grabbing a page between chapters keeps the same target unless the swipe reverses", () => {
	const [opening, tall, next] = chapters;
	const range = chapterSwipeRange(tall, 340, opening, next);
	expect(chapterSwipeTarget(380, 340, tall, range)).toEqual({
		index: 1,
		top: 600,
	});
	expect(chapterSwipeTarget(300, 340, tall, range)).toEqual({
		index: 0,
		top: 0,
	});
});
