export interface WrappedRange {
	start: number | null;
	end: number;
	from: string | null;
	through: string;
	timezone: string;
}

export const FIRST_LISTEN_YEAR = 2002;

export function localDay(date: Date): string {
	const year = date.getFullYear();
	const month = String(date.getMonth() + 1).padStart(2, "0");
	const day = String(date.getDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

export function parseLocalDay(value: string): Date | null {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
	const date = new Date(`${value}T00:00:00`);
	return Number.isFinite(date.getTime()) && localDay(date) === value
		? date
		: null;
}

export function addDays(date: Date, count: number): Date {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate() + count);
}

export function eligibleWrappedYear(now: Date): number {
	return now.getFullYear() - (now.getMonth() < 11 ? 1 : 0);
}

export function wrappedRange(
	preset: string,
	from: string,
	through: string,
	now = new Date(),
): WrappedRange | null {
	const today = localDay(now);
	let start = parseLocalDay(from);
	let last = parseLocalDay(through);
	if (preset !== "custom") {
		last = addDays(now, 0);
		if (preset === "all") {
			start = null;
		} else if (preset === "year") {
			start = new Date(now.getFullYear(), 0, 1);
		} else if (preset.startsWith("days-")) {
			start = addDays(now, 1 - Number(preset.slice(5)));
		} else {
			const year = Number(preset);
			start = new Date(year, 0, 1);
			last = new Date(year, 11, 31);
		}
	}
	if (!last || !Number.isFinite(last.getTime()) || localDay(last) > today) {
		return null;
	}
	if (preset !== "all" && (!start || !(start <= last))) return null;
	return {
		start: start ? start.getTime() / 1000 : null,
		end: Math.min(
			addDays(last, 1).getTime() / 1000,
			Math.floor(now.getTime() / 1000) + 1,
		),
		from: start ? localDay(start) : null,
		through: localDay(last),
		timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
	};
}
