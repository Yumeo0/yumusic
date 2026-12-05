export const MAX_CATALOG_ALIASES = 32;
export const MAX_CATALOG_ALIAS_LENGTH = 512;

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
