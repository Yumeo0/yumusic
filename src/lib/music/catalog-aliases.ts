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

export const CATALOG_TITLE_TYPES = [
	"original",
	"translation",
	"romanization",
	"alias",
] as const;
export const CATALOG_ARTIST_NAME_TYPES = [
	...CATALOG_TITLE_TYPES,
	"legal",
] as const;
export type CatalogTitleType = (typeof CATALOG_TITLE_TYPES)[number];
export type CatalogArtistNameType = (typeof CATALOG_ARTIST_NAME_TYPES)[number];
export type CatalogNameEntry<T extends string = CatalogArtistNameType> = {
	value: string;
	type: T;
	language?: string;
	primary?: true;
};
export type CatalogTitleEntry = CatalogNameEntry<CatalogTitleType>;
export type CatalogArtistNameEntry = CatalogNameEntry<CatalogArtistNameType>;

export const catalogTitleTypeLabels: Record<CatalogTitleType, string> = {
	original: "Original",
	translation: "Translation",
	romanization: "Romanization",
	alias: "Alias",
};
export const catalogArtistNameTypeLabels: Record<
	CatalogArtistNameType,
	string
> = {
	...catalogTitleTypeLabels,
	legal: "Legal name",
};

export const CATALOG_COMMON_LANGUAGES = [
	{ code: "ja", label: "Japanese" },
	{ code: "en", label: "English" },
	{ code: "ja-Latn", label: "Japanese (Latin)" },
	{ code: "ko", label: "Korean" },
	{ code: "ko-Latn", label: "Korean (Latin)" },
	{ code: "zh", label: "Chinese" },
	{ code: "zh-Hant", label: "Traditional Chinese" },
	{ code: "zh-Latn", label: "Chinese (Latin)" },
	{ code: "de", label: "German" },
	{ code: "fr", label: "French" },
	{ code: "es", label: "Spanish" },
	{ code: "pt", label: "Portuguese" },
	{ code: "it", label: "Italian" },
	{ code: "ru", label: "Russian" },
	{ code: "id", label: "Indonesian" },
	{ code: "th", label: "Thai" },
	{ code: "vi", label: "Vietnamese" },
	{ code: "ar", label: "Arabic" },
];

export function normalizeCatalogLanguage(value: unknown): string | undefined {
	if (typeof value !== "string") return;
	const tag = value.trim().replaceAll("_", "-").toLowerCase();
	if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,3}$/i.test(tag)) return;
	return tag
		.split("-")
		.map((part, index) => {
			if (!index) return part;
			if (/^[a-z]{4}$/.test(part)) return part[0].toUpperCase() + part.slice(1);
			return /^[a-z]{2}$/.test(part) ? part.toUpperCase() : part;
		})
		.join("-");
}

export function formatCatalogLanguage(code?: string): string {
	const tag = normalizeCatalogLanguage(code);
	if (!tag) return code ?? "";
	const common = CATALOG_COMMON_LANGUAGES.find(({ code }) => code === tag);
	if (common) return common.label;
	try {
		return new Intl.DisplayNames(["en"], { type: "language" }).of(tag) ?? tag;
	} catch {
		return tag;
	}
}

export function readCatalogTitleType(value: unknown) {
	return CATALOG_TITLE_TYPES.find((type) => type === value);
}
export function readCatalogArtistNameType(value: unknown) {
	return CATALOG_ARTIST_NAME_TYPES.find((type) => type === value);
}

export function inferLanguageFromScript(text: string): string | undefined {
	const languages = [
		/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) && "ja",
		/\p{Script=Hangul}/u.test(text) && "ko",
		/\p{Script=Thai}/u.test(text) && "th",
	].filter(Boolean);
	if (languages.length === 1) return languages[0] || undefined;
}

export function normalizeCatalogNameEntries<T extends CatalogArtistNameType>(
	entries: readonly CatalogNameEntry<T>[],
	canonical = "",
): CatalogNameEntry<T>[] {
	const seen = new Map<string, CatalogNameEntry<T>>();
	const exclude = canonical.trim().normalize("NFC").toLowerCase();
	for (const entry of entries) {
		const value = entry.value.trim().normalize("NFC");
		const key = value.toLowerCase();
		if (
			!value ||
			key === exclude ||
			Array.from(value).length > MAX_CATALOG_ALIAS_LENGTH
		)
			continue;
		const prior = seen.get(key);
		if (!prior && seen.size >= MAX_CATALOG_ALIASES) continue;
		const upgrade = prior?.type === "alias" && entry.type !== "alias";
		const language = normalizeCatalogLanguage(entry.language);
		const mergedLanguage = upgrade
			? (language ?? prior?.language)
			: (prior?.language ?? language);
		seen.set(key, {
			value: prior?.value ?? value,
			type: upgrade ? entry.type : (prior?.type ?? entry.type),
			...(mergedLanguage && { language: mergedLanguage }),
			...((entry.primary || prior?.primary) && { primary: true }),
		});
	}
	return [...seen.values()];
}

export function readCatalogNameEntries(
	value: unknown,
	kind: "title",
): CatalogTitleEntry[] | undefined;
export function readCatalogNameEntries(
	value: unknown,
	kind: "artist",
): CatalogArtistNameEntry[] | undefined;
export function readCatalogNameEntries(
	value: unknown,
	kind: "title" | "artist",
): CatalogNameEntry[] | undefined {
	if (!Array.isArray(value) || value.length > MAX_CATALOG_ALIASES) return;
	const entries: CatalogNameEntry[] = [];
	for (const item of value) {
		if (!item || typeof item !== "object" || Array.isArray(item)) return;
		const type =
			kind === "title"
				? readCatalogTitleType(item.type)
				: readCatalogArtistNameType(item.type);
		const language = normalizeCatalogLanguage(item.language);
		const text =
			typeof item.value === "string" && item.value.trim().normalize("NFC");
		if (
			!type ||
			!text ||
			Array.from(text).length > MAX_CATALOG_ALIAS_LENGTH ||
			(item.language !== undefined && !language) ||
			(item.primary !== undefined && item.primary !== true)
		)
			return;
		entries.push({ value: text, type, language, primary: item.primary });
	}
	return normalizeCatalogNameEntries(entries);
}

export function catalogEntryValues(
	entries: readonly { value: string }[],
	canonical = "",
) {
	return catalogAliases(
		entries.map((entry) => entry.value),
		canonical,
	);
}

export function mergeCatalogNameEntries<
	T extends CatalogArtistNameType = CatalogTitleType,
>(
	lists: readonly (readonly CatalogNameEntry<T>[] | undefined)[],
	legacy: readonly string[] = [],
	canonical = "",
): CatalogNameEntry<T | "alias">[] {
	return normalizeCatalogNameEntries<T | "alias">(
		[
			...lists.flatMap((list) => list ?? []),
			...legacy.map((value) => ({ value, type: "alias" as const })),
		],
		canonical,
	);
}

function writingSystem(text: string) {
	const letters = text.replace(/[^\p{L}]/gu, "");
	if (!letters) return;
	return /^\p{Script=Latin}+$/u.test(letters) ? "latin" : "non-latin";
}

export function inferredCatalogNameType(
	primary: string,
	value: string,
	language?: string,
): CatalogTitleType {
	if (language?.split("-").includes("Latn")) return "romanization";
	const source = writingSystem(primary);
	const alias = writingSystem(value);
	if (source === "non-latin" && alias === "latin") return "translation";
	if (source === "latin" && alias === "non-latin") return "original";
	return "alias";
}

export function musicBrainzAliasesToNameEntries(
	aliases: readonly CatalogMusicBrainzAlias[],
	kind: "title",
	primaryText?: string,
): CatalogTitleEntry[];
export function musicBrainzAliasesToNameEntries(
	aliases: readonly CatalogMusicBrainzAlias[],
	kind: "artist",
	primaryText?: string,
): CatalogArtistNameEntry[];
export function musicBrainzAliasesToNameEntries(
	aliases: readonly CatalogMusicBrainzAlias[],
	kind: "title" | "artist",
	primaryText?: string,
): CatalogNameEntry[];
export function musicBrainzAliasesToNameEntries(
	aliases: readonly CatalogMusicBrainzAlias[],
	kind: "title" | "artist",
	primaryText = "",
): CatalogNameEntry[] {
	const entries: CatalogNameEntry[] = [];
	for (const { name, type, locale, primary } of aliases) {
		if (type === "Search hint" || (kind === "title" && type === "Legal name"))
			continue;
		const language = normalizeCatalogLanguage(locale);
		entries.push({
			value: name,
			type:
				type === "Legal name"
					? "legal"
					: inferredCatalogNameType(primaryText, name, language),
			language,
			primary,
		});
	}
	return normalizeCatalogNameEntries(entries, primaryText);
}
