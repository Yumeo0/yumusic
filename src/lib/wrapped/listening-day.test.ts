import { expect, test } from "bun:test";
import { wrappedListeningDay } from "./listening-day";

const listening = (plays: Record<number, number>) =>
	Array.from({ length: 24 }, (_, hour) => plays[hour] ?? 0);

test("listening habits name the dominant daypart separately from the busiest hour", () => {
	const day = wrappedListeningDay(listening({ 8: 30, 12: 25, 13: 20, 15: 25 }));
	expect(day?.title).toBe("Afternoon Headliner");
	expect(day?.peakHour).toBe(8);
	expect(day?.periods[2].share).toBe(0.7);
});

test("tied morning and evening listening is labeled as a split", () => {
	const day = wrappedListeningDay(listening({ 8: 50, 20: 50 }));
	expect(day?.title).toBe("Double Shift DJ");
	expect(day?.peakHours).toBe(2);
	expect(day?.dominant).toBeUndefined();
});

test("uniform listening has no leading daypart or single peak hour", () => {
	const day = wrappedListeningDay(Array<number>(24).fill(1));
	expect(day?.title).toBe("Round-the-Clock Rotation");
	expect(day?.peakHours).toBe(24);
	expect(day?.dominant).toBeUndefined();
});

test("no listening nickname is assigned when all hourly counts are zero", () => {
	expect(wrappedListeningDay(listening({}))).toBeUndefined();
});
