import type { WrappedListen } from "./history";
import { wrappedRange } from "./range";
import { WRAPPED_RARITY_TIERS, type WrappedRarity } from "./rarity";
import { makeRecap } from "./recap";
import type { WrappedSnapshot } from "./saved";
import { WRAPPED_SECTIONS } from "./sections";

const records = [
	["Blue Hour", "Glass Harbor", "Low Tide", 256, "#233a6b", "#97e3c2"],
	["Signal Fires", "Aster Vale", "Night Signals", 192, "#783752", "#ffcb81"],
	["Quartz", "Sable Lines", "Mirage", 148, "#65488d", "#e7b6f5"],
	[
		"Half Light",
		"Paper Satellites",
		"Static Gardens",
		127,
		"#205656",
		"#d9e78f",
	],
	["Afterimage", "Northbound", "Soft Focus", 99, "#943c43", "#f7b172"],
	["Coastline", "Glass Harbor", "Low Tide", 67, "#233a6b", "#97e3c2"],
	["Daybreak", "Echo Bloom", "Sunroom", 48, "#5c5189", "#efbab6"],
] as const;

const sampleRange = wrappedRange("2025", "", "", new Date(2026, 0, 1));
if (!sampleRange) throw new Error("Missing Wrapped preview range");
const range = sampleRange;
const sections = WRAPPED_SECTIONS.map(({ id }) => id);
const listeningHours = [
	15, 14, 15, 16, 15, 13, 16, 14, 17, 15, 12, 9, 10, 19, 21, 2,
];

function cover(base: string, ink: string) {
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240"><rect width="240" height="240" fill="${base}"/><circle cx="130" cy="104" r="67" fill="${ink}"/><path d="M0 174 240 73M0 190 240 89M0 206 240 105M0 222 240 121" stroke="${base}" stroke-width="8"/><path d="M20 220h72" stroke="${ink}" stroke-width="3"/></svg>`;
	return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function portrait(base: string, ink: string) {
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240"><rect width="240" height="240" fill="${base}"/><circle cx="120" cy="112" r="92" fill="none" stroke="${ink}" stroke-opacity=".35" stroke-width="2"/><circle cx="120" cy="91" r="38" fill="${ink}"/><path d="M45 230v-22a75 66 0 0 1 150 0v22Z" fill="${ink}"/></svg>`;
	return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const listens = records.flatMap(
	([title, credit, album, plays, base, ink], index) => {
		const image = cover(base, ink);
		return Array.from(
			{ length: plays },
			(_, play): WrappedListen => ({
				at:
					new Date(
						2025,
						Math.floor(play / 24),
						1 + ((play + index) % 20),
						listeningHours[(play + index * 3) % listeningHours.length],
					).getTime() / 1000,
				title,
				trackName: title,
				credit,
				artists: [{ name: credit }],
				album,
				cover: image,
				durationSeconds: 194 + index * 16,
			}),
		);
	},
);

const recap = makeRecap(listens, range, sections);
const artistPortraits = new Map<string, string>(
	records.map(([, artist, , , base, ink]) => [artist, portrait(base, ink)]),
);
const artists = recap.artists.map((artist) => ({
	...artist,
	cover: artistPortraits.get(artist.label),
}));
const trackIds = recap.songs.map(({ id }) => id);
const genres = (
	[
		["Dream pop", 0.38],
		["Electronic", 0.26],
		["Indie rock", 0.18],
		["Ambient", 0.11],
		["Shoegaze", 0.07],
	] as const
).map(([label, share], index) => ({
	id: label,
	label,
	count: recap.total * share,
	trackIds: trackIds.slice(index, index + 2),
}));
const decades = [
	{ label: "2010s", count: 452 },
	{ label: "2020s", count: 291 },
	{ label: "1990s", count: 127 },
	{ label: "2000s", count: 67 },
];

export function wrappedPreviewSnapshot(
	scene: WrappedRarity["scene"],
): WrappedSnapshot {
	const index = WRAPPED_RARITY_TIERS.findIndex((tier) => tier.scene === scene);
	const low = WRAPPED_RARITY_TIERS[index].minimum;
	const high = WRAPPED_RARITY_TIERS[index + 1]?.minimum ?? 1;
	const rare = Math.round((recap.total * (low + high)) / 2);
	return {
		version: 1,
		range,
		sections,
		recap: { ...recap, artists },
		soundtrack: [],
		insights: {
			genres: {
				classified: recap.total,
				genres,
				trackIds: genres[0].trackIds,
				periods: [],
				unavailable: false,
			},
			eras: {
				classified: recap.total,
				decades,
				years: [
					{ year: 1998, count: 127 },
					{ year: 2006, count: 67 },
					{ year: 2015, count: 256 },
					{ year: 2017, count: 196 },
					{ year: 2021, count: 99 },
					{ year: 2025, count: 192 },
				],
				trackIds: [trackIds[0], trackIds[2]],
				oldest: { title: recap.songs[3].label, year: 1998 },
				newest: {
					title: recap.songs[1].label,
					year: 2025,
					trackId: trackIds[1],
				},
				unavailable: false,
			},
			rarity: {
				covered: recap.total,
				rare,
				share: rare / recap.total,
				tracks: recap.songs.length,
				gems: [{ track: recap.songs[1], listeners: 292 }],
				unavailable: false,
				checkedAt: range.end * 1000,
			},
		},
	};
}
