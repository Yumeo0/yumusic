import type { ReleaseYearCount, WrappedInsights } from "./insights";

const SHELF_SIZE = 4;
const RELEASE_WINDOW_YEARS = 5;
const FORMATIVE_AGE = 19;
const percent = new Intl.NumberFormat(undefined, {
	style: "percent",
	maximumFractionDigits: 1,
});

export type ReleaseEras = NonNullable<ReturnType<typeof releaseEras>>;

function mostPlayedReleaseWindow(years: ReleaseYearCount[], wrapYear: number) {
	const counts = new Map<number, number>();
	for (const { year, count } of years) {
		if (
			Number.isInteger(year) &&
			year >= 1000 &&
			year <= wrapYear &&
			Number.isFinite(count) &&
			count > 0
		)
			counts.set(year, (counts.get(year) ?? 0) + count);
	}
	if (!counts.size) return undefined;
	const datedPlays = [...counts.values()].reduce(
		(sum, count) => sum + count,
		0,
	);
	const span = RELEASE_WINDOW_YEARS - 1;
	let best:
		| { from: number; through: number; plays: number; centering: number }
		| undefined;
	const lastStart = Math.min(Math.max(...counts.keys()), wrapYear - span);
	for (
		let from = Math.min(...counts.keys()) - span;
		from <= lastStart;
		from++
	) {
		let plays = 0;
		let weightedYear = 0;
		const through = from + span;
		for (let year = from; year <= through; year++) {
			const count = counts.get(year) ?? 0;
			plays += count;
			weightedYear += year * count;
		}
		if (!plays) continue;
		// Keep the window centered on the music that actually played when leading windows tie.
		const centering = Math.abs(weightedYear / plays - (from + span / 2));
		if (
			!best ||
			plays > best.plays ||
			(plays === best.plays && centering <= best.centering)
		)
			best = { from, through, plays, centering };
	}
	if (best)
		return {
			from: best.from,
			through: best.through,
			share: best.plays / datedPlays,
		};
}

export function releaseEras(
	insight: WrappedInsights["eras"],
	wrapYear: number,
) {
	if (!insight?.decades.length) return undefined;
	const ranked = insight.decades
		.filter(({ count }) => count > 0)
		.sort((a, b) => b.count - a.count);
	const favorite = ranked[0];
	if (!favorite) return undefined;
	const catalog = [...ranked].sort((a, b) =>
		a.label.localeCompare(b.label, undefined, { numeric: true }),
	);
	const classified = Math.max(
		Number.isFinite(insight.classified) ? insight.classified : 0,
		ranked.reduce((total, { count }) => total + count, 0),
	);
	const window = mostPlayedReleaseWindow(insight.years, wrapYear);
	const age = window
		? Math.round(wrapYear - (window.from + window.through) / 2 + FORMATIVE_AGE)
		: undefined;
	const caption = window
		? `Music from ${window.from}–${window.through} made up ${percent.format(window.share)} of your plays with release dates.`
		: `The ${favorite.label} was your most-played release decade.`;
	const leading = new Set(ranked.slice(0, SHELF_SIZE));
	const sleeves = catalog.filter((decade) => leading.has(decade));
	const otherPlays =
		classified - sleeves.reduce((total, { count }) => total + count, 0);
	return {
		age,
		caption,
		favorite: favorite.label,
		classified,
		sleeves,
		otherPlays,
		otherDecades: ranked.length - sleeves.length,
		oldest: insight.oldest,
		newest: insight.newest,
	};
}
