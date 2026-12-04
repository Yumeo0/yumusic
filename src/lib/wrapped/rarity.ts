export const WRAPPED_RARITY_TIERS = [
	{
		minimum: 0,
		scene: "sunrise",
		event: "Sunrise",
		title: "Mainstream enjoyer",
	},
	{
		minimum: 0.15,
		scene: "conjunction",
		event: "Planetary conjunction",
		title: "Curious listener",
	},
	{
		minimum: 0.4,
		scene: "meteors",
		event: "Meteor shower",
		title: "Deep-cut explorer",
	},
	{
		minimum: 0.7,
		scene: "eclipse",
		event: "Total solar eclipse",
		title: "One of a kind",
	},
] as const;

export type WrappedRarity = (typeof WRAPPED_RARITY_TIERS)[number];

export function wrappedRarity(share: number | null | undefined) {
	if (share == null || !Number.isFinite(share) || share > 1) return;
	return WRAPPED_RARITY_TIERS.findLast(({ minimum }) => share >= minimum);
}
