import { isSavedWrappedCue, type SavedWrappedCue } from "./highlights";
import type { WrappedInsights } from "./insights";
import type { WrappedRange } from "./range";
import type { WrappedRecap } from "./recap";
import { WRAPPED_SECTIONS, type WrappedSection } from "./sections";

export type WrappedSnapshot = {
	version: 1;
	range: WrappedRange;
	sections: WrappedSection[];
	recap: WrappedRecap;
	insights: WrappedInsights;
	soundtrack: SavedWrappedCue[];
};

export type WrappedSummary = {
	id: string;
	createdAt: string;
	username: string;
	from: string | null;
	through: string;
	total: number;
};

export type SavedWrapped = {
	summary: WrappedSummary;
	snapshot: WrappedSnapshot;
};

export function wrappedYear({
	from,
	through,
}: Pick<WrappedRange, "from" | "through">): number | null {
	const year = from?.slice(0, 4);
	return year &&
		from === `${year}-01-01` &&
		through >= `${year}-12-01` &&
		through <= `${year}-12-31`
		? Number(year)
		: null;
}

export async function yearlyWrappedId(username: string, year: number) {
	// Devices use the same UUID so account sync can keep the first snapshot.
	const name = new TextEncoder().encode(
		JSON.stringify(["yumusic:wrapped", username, year]),
	);
	const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", name));
	hash[6] = (hash[6] & 0x0f) | 0x80;
	hash[8] = (hash[8] & 0x3f) | 0x80;
	const hex = Array.from(hash.subarray(0, 16), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
	return [
		hex.slice(0, 8),
		hex.slice(8, 12),
		hex.slice(12, 16),
		hex.slice(16, 20),
		hex.slice(20),
	].join("-");
}

export async function isAutomaticWrapped(
	summary: Pick<WrappedSummary, "id" | "username" | "from" | "through">,
): Promise<boolean> {
	if (summary.id[14] !== "8") return false;
	const year = wrappedYear(summary);
	return (
		year !== null &&
		summary.id.toLowerCase() === (await yearlyWrappedId(summary.username, year))
	);
}

export function newSavedWrapped(
	username: string,
	range: WrappedRange,
	sections: WrappedSection[],
	recap: WrappedRecap,
	insights: WrappedInsights,
	soundtrack: SavedWrappedCue[] = [],
): SavedWrapped {
	return {
		summary: {
			id: crypto.randomUUID(),
			createdAt: new Date().toISOString(),
			username,
			from: range.from,
			through: range.through,
			total: recap.total,
		},
		snapshot: {
			version: 1,
			range,
			sections,
			recap,
			insights,
			soundtrack,
		},
	};
}

export function isWrappedId(id: string) {
	return /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(id);
}

export function isCustomWrappedId(id: string) {
	return id[14] === "4" && isWrappedId(id);
}

const object = (value: unknown): value is Record<string, unknown> =>
	value !== null && typeof value === "object" && !Array.isArray(value);
const finite = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value);
const trackIds = (value: unknown): boolean =>
	Array.isArray(value) && value.every((id) => typeof id === "string");
const day = (value: unknown): value is string =>
	typeof value === "string" &&
	/^\d{4}-\d{2}-\d{2}$/.test(value) &&
	Number.isFinite(Date.parse(value));
const rows = (value: unknown): value is Record<string, unknown>[] =>
	Array.isArray(value) &&
	value.every(
		(row) => object(row) && typeof row.label === "string" && finite(row.count),
	);

export function readWrappedSnapshot(value: unknown): WrappedSnapshot {
	if (object(value) && value.version === 1) {
		const { range, sections, recap, insights, soundtrack } = value;
		if (
			object(range) &&
			(range.from === null || day(range.from)) &&
			day(range.through) &&
			(range.start === null || finite(range.start)) &&
			finite(range.end) &&
			typeof range.timezone === "string" &&
			Array.isArray(sections) &&
			sections.length > 0 &&
			sections.every((id) =>
				WRAPPED_SECTIONS.some((section) => section.id === id),
			) &&
			object(recap) &&
			finite(recap.total) &&
			finite(recap.listeningSeconds) &&
			finite(recap.timedListens) &&
			finite(recap.activeDays) &&
			finite(recap.albumPlays) &&
			finite(recap.topTenPlays) &&
			rows(recap.songs) &&
			recap.songs.every(
				(song) =>
					finite(song.timedListens) &&
					typeof song.titleFromYouTube === "boolean",
			) &&
			rows(recap.artists) &&
			rows(recap.albums) &&
			object(recap.activity) &&
			typeof recap.activity.unit === "string" &&
			rows(recap.activity.rows) &&
			Array.isArray(recap.weekdays) &&
			recap.weekdays.every(finite) &&
			Array.isArray(recap.hours) &&
			recap.hours.every(finite) &&
			trackIds(recap.habitsTrackIds) &&
			Array.isArray(recap.monthlyFavorites) &&
			Array.isArray(soundtrack) &&
			soundtrack.every(isSavedWrappedCue) &&
			object(insights) &&
			(insights.genres === undefined ||
				(object(insights.genres) &&
					rows(insights.genres.genres) &&
					insights.genres.genres.every((genre) => trackIds(genre.trackIds)) &&
					trackIds(insights.genres.trackIds) &&
					Array.isArray(insights.genres.periods))) &&
			(insights.rarity === undefined ||
				(object(insights.rarity) && Array.isArray(insights.rarity.gems))) &&
			(insights.eras === undefined ||
				(object(insights.eras) &&
					rows(insights.eras.decades) &&
					trackIds(insights.eras.trackIds) &&
					Array.isArray(insights.eras.years) &&
					insights.eras.years.every(
						(item) => object(item) && finite(item.year) && finite(item.count),
					)))
		) {
			try {
				new Intl.DateTimeFormat(undefined, { timeZone: range.timezone });
				return value as WrappedSnapshot;
			} catch {
				// The report's timezone must be usable on this device.
			}
		}
	}
	throw new Error("This saved Wrapped could not be opened.");
}
