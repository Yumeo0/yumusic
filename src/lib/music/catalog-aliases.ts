export const MAX_CATALOG_ALIASES = 32;
export const MAX_CATALOG_ALIAS_LENGTH = 512;

export function catalogAliases(
	values: readonly (string | undefined)[],
	canonical: string,
): string[] {
	const key = (name: string) => name.trim().normalize("NFC").toLowerCase();
	const seen = new Set([key(canonical), ""]);
	const aliases: string[] = [];
	for (const value of values) {
		const name = value?.trim().normalize("NFC");
		if (!name || Array.from(name).length > MAX_CATALOG_ALIAS_LENGTH) continue;
		const normalized = key(name);
		if (seen.has(normalized)) continue;
		seen.add(normalized);
		aliases.push(name);
		if (aliases.length === MAX_CATALOG_ALIASES) break;
	}
	return aliases;
}
