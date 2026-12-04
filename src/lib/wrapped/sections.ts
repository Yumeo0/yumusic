export const WRAPPED_SECTIONS = [
	{
		id: "overview",
		title: "Overview",
		description: "Plays, library breadth and busiest day",
	},
	{
		id: "songs",
		title: "Top songs",
		description: "Your most played recordings",
	},
	{
		id: "artists",
		title: "Top artists",
		description: "Favorite artists and their top songs",
	},
	{
		id: "albums",
		title: "Top albums",
		description: "Your most played releases",
	},
	{
		id: "genres",
		title: "Top Genre Radio",
		description: "Your genre mix and how it changed",
	},
	{
		id: "rarity",
		title: "Taste rarity",
		description: "How many people heard your favorites",
	},
	{
		id: "habits",
		title: "Listening habits",
		description: "Peak hours, active days and streaks",
	},
	{
		id: "repeat",
		title: "On repeat",
		description: "Monthly favorites and replay records",
	},
	{
		id: "eras",
		title: "Release eras",
		description: "The decades you went back to",
	},
] as const;

export type WrappedSection = (typeof WRAPPED_SECTIONS)[number]["id"];

export const DEFAULT_WRAPPED_SECTIONS = WRAPPED_SECTIONS.slice(0, 6).map(
	({ id }) => id,
);
