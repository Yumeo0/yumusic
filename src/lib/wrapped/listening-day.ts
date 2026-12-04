const dayparts = [
	{ id: "overnight", label: "Overnight", title: "Midnight Mixtaper" },
	{ id: "morning", label: "Morning", title: "First Light DJ" },
	{ id: "afternoon", label: "Afternoon", title: "Afternoon Headliner" },
	{ id: "evening", label: "Evening", title: "Night Shift DJ" },
] as const;

const HOURS_IN_DAY = 24;
export const HOURS_PER_DAYPART = 6;
const percent = new Intl.NumberFormat(undefined, {
	style: "percent",
	maximumFractionDigits: 1,
});

export function wrappedListeningDay(hours: readonly number[]) {
	const counts = Array.from({ length: HOURS_IN_DAY }, (_, hour) => {
		const count = hours[hour];
		return Number.isFinite(count) && count > 0 ? count : 0;
	});
	const total = counts.reduce((sum, count) => sum + count, 0);
	if (!total) return undefined;

	const peak = Math.max(...counts);
	const periods = dayparts.map((part, index) => {
		const start = index * HOURS_PER_DAYPART;
		const count = counts
			.slice(start, start + HOURS_PER_DAYPART)
			.reduce((sum, plays) => sum + plays, 0);
		return { ...part, start, count, share: count / total };
	});
	const [first, second] = [...periods].sort((a, b) => b.count - a.count);
	const dominant =
		first.count * 10 >= total * 4 && (first.count - second.count) * 10 >= total;
	const split = !dominant && (first.count + second.count) * 10 >= total * 7;
	const title = dominant
		? first.title
		: split
			? "Double Shift DJ"
			: "Round-the-Clock Rotation";
	const caption = dominant
		? `${first.label} listening made up ${percent.format(first.share)} of your plays.`
		: split
			? `${first.label} and ${second.label.toLowerCase()} shared ${percent.format(first.share + second.share)} of your plays.`
			: first.count === second.count
				? `Your busiest parts of the day each had ${percent.format(first.share)} of your plays.`
				: `You kept the music going throughout the day. ${first.label} led with ${percent.format(first.share)} of your plays.`;
	return {
		counts,
		periods,
		peak,
		peakHour: counts.indexOf(peak),
		peakHours: counts.filter((count) => count === peak).length,
		dominant: dominant ? first.id : undefined,
		title,
		caption,
	};
}

const clockHour = new Intl.DateTimeFormat(undefined, {
	hour: "numeric",
	timeZone: "UTC",
});

export const listeningHour = (hour: number) =>
	clockHour.format(Date.UTC(2024, 0, 1, hour));

export type WrappedListeningDay = NonNullable<
	ReturnType<typeof wrappedListeningDay>
>;
