export const songArtistRoleLabels = {
	primary: "Primary",
	additional: "Additional",
	featured: "Featured",
} as const;

export type SongArtistRole = keyof typeof songArtistRoleLabels;

export function readSongArtistRole(value: unknown): SongArtistRole | undefined {
	if (value === "primary" || value === "additional" || value === "featured")
		return value;
}
