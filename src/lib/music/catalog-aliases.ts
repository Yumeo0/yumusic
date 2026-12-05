export const MAX_CATALOG_ALIASES = 32;
export const MAX_CATALOG_ALIAS_LENGTH = 512;

export type CatalogMusicBrainzAlias = {
	name: string;
	type: "Artist name" | "Legal name" | "Recording name" | "Search hint" | null;
	locale?: string;
	primary?: true;
};

type AliasEntity = "artist" | "recording";

function readMusicBrainzAlias(
	value: unknown,
	entity: AliasEntity,
): CatalogMusicBrainzAlias | undefined {
	if (!value || typeof value !== "object") return;
	const { name, type, locale, primary } = value as Record<string, unknown>;
	const text = typeof name === "string" && name.trim().normalize("NFC");
	if (!text || Array.from(text).length > MAX_CATALOG_ALIAS_LENGTH) return;
	if (
		type != null &&
		type !== "Search hint" &&
		type !== "Recording name" &&
		type !== "Artist name" &&
		type !== "Legal name"
	)
		return;
	if (
		(entity === "artist" && type === "Recording name") ||
		(entity === "recording" &&
			(type === "Artist name" || type === "Legal name"))
	)
		return;
	if (
		locale != null &&
		(typeof locale !== "string" ||
			!/^[a-z]{2,3}(?:[-_][a-z0-9]{2,8}){0,3}$/i.test(locale))
	)
		return;
	if (primary != null && typeof primary !== "boolean") return;
	return {
		name: text,
		type: type ?? null,
		...(locale && { locale }),
		...(primary === true && { primary }),
	};
}

export function collectMusicBrainzAliases(
	values: readonly unknown[],
	entity: AliasEntity,
) {
	const aliases = new Map<string, CatalogMusicBrainzAlias>();
	for (const value of values) {
		const alias = readMusicBrainzAlias(value, entity);
		if (!alias) continue;
		const key = JSON.stringify([alias.name, alias.type, alias.locale]);
		if (!aliases.has(key) || alias.primary) aliases.set(key, alias);
		if (aliases.size >= MAX_CATALOG_ALIASES) break;
	}
	return [...aliases.values()];
}

export function readMusicBrainzAliases(value: unknown, entity: AliasEntity) {
	if (!Array.isArray(value) || value.length > MAX_CATALOG_ALIASES) return;
	const aliases = value.map((alias) => readMusicBrainzAlias(alias, entity));
	return aliases.every((alias) => alias !== undefined) ? aliases : undefined;
}

// YouTube localizes the generated Topic label, even on some official artist channels.
const topicLabels = new Set([
	"topic",
	"tema",
	"téma",
	"tēma",
	"teema",
	"thema",
	"temat",
	"tópico",
	"topik",
	"onderwerp",
	"emne",
	"ämne",
	"efni",
	"aihekanava",
	"sujet",
	"subiect",
	"paksa",
	"konu",
	"mövzu",
	"mavzu",
	"mada",
	"gaia",
	"chủ đề",
	"тема",
	"тэма",
	"сэдэв",
	"тақырып",
	"θέμα",
	"თემა",
	"թեմա",
	"נושא",
	"موضوع",
	"عنوان",
	"الموضوع",
	"ርዕስ",
	"isihloko",
	"विषय",
	"বিষয়",
	"বিষয়বস্তু",
	"ਵਿਸ਼ਾ",
	"મુદ્દો",
	"ବିଷୟ",
	"தலைப்பு",
	"అంశం",
	"ವಿಷಯ",
	"വിഷയം",
	"මාතෘකාව",
	"หัวข้อ",
	"ຫົວຂໍ້",
	"ခေါင်းစဉ်",
	"ប្រធានបទ",
	"主题",
	"主題",
	"トピック",
	"주제",
]);
const topicPlaceholders = new Set(["topic", "тема", "الموضوع"]);

function stripTopicLabel(value: string): string | undefined {
	const title = value
		.normalize("NFC")
		.replace(/\p{Cf}/gu, "")
		.trim();
	const separators = [
		...title.matchAll(/\s+[-\u2010-\u2015]\s+|\s*[:：՝]\s*/gu),
	];
	const first = separators[0];
	const last = separators.at(-1);
	if (!first || !last) return;
	if (topicLabels.has(title.slice(0, first.index).toLowerCase()))
		return title.slice(first.index + first[0].length);
	if (topicLabels.has(title.slice(last.index + last[0].length).toLowerCase()))
		return title.slice(0, last.index);
}

export function youtubeArtistName(value: string): string {
	return stripTopicLabel(value) || value;
}

/** Strip generated labels from YouTube names while keeping plain artist localizations. */
export function withoutYouTubeTopicAliases(
	names: readonly string[],
	channelTitle?: string,
): string[] {
	const generated = (name: string) =>
		stripTopicLabel(name) !== undefined || name.trimStart().startsWith("[ᐅ");
	const hasTopicLabels =
		(channelTitle && generated(channelTitle)) || names.some(generated);
	return names.filter(
		(name) =>
			!generated(name) &&
			!(
				hasTopicLabels &&
				topicPlaceholders.has(
					name
						.replace(/\p{Cf}/gu, "")
						.trim()
						.toLowerCase(),
				)
			),
	);
}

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
