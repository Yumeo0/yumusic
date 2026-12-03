import { expect, test } from "bun:test";
import { chapterSettleTarget } from "./use-wrapped-chapter-scroll";

const story = {
	height: 600,
	maxTop: 2225,
	chapterStarts: [0, 600, 1600, 2200],
};

test("an approach from outside a chapter edge can settle on either side", () => {
	expect(chapterSettleTarget({ ...story, origin: 460, top: 578 })).toBe(600);
	expect(chapterSettleTarget({ ...story, origin: 460, top: 612 })).toBe(600);
	expect(chapterSettleTarget({ ...story, origin: 740, top: 612 })).toBe(600);
	expect(chapterSettleTarget({ ...story, origin: 740, top: 578 })).toBe(600);
});

test("small wheel steps can leave a chapter edge without snapping back", () => {
	for (let origin = 600; origin < 800; origin += 8) {
		expect(
			chapterSettleTarget({ ...story, origin, top: origin + 8 }),
		).toBeUndefined();
	}
	expect(
		chapterSettleTarget({ ...story, origin: 575, top: 625 }),
	).toBeUndefined();
});

test("tall chapter interiors and the final screen's bottom are left alone", () => {
	expect(
		chapterSettleTarget({ ...story, origin: 713, top: 931 }),
	).toBeUndefined();
	expect(
		chapterSettleTarget({ ...story, origin: 2030, top: 2225 }),
	).toBeUndefined();
});
