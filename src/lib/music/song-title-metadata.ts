import {
	detectTitleTags,
	displayArtistName,
	displayDualLanguageAlias,
	findArtistCredit,
	formatTitleParts,
	joinArtists,
	remixAuthors,
	resolveLocalizedName,
	type TitleCredit,
	type TitleMode,
	type TitleTag,
} from "../utils/title.ts";
import type { CatalogTitleEntry } from "./catalog-aliases.ts";
import { CATALOG_METADATA_VERSION } from "./catalog-policy.ts";
import { recordingVersion } from "./recording-match.ts";
import type { Song } from "./song.ts";

type TitleByMode = Record<TitleMode, string>;

const remixKinds = {
	bootleg: /\bbootleg\b/i,
	mashup: /\bmash[ -]?up\b/i,
	vip: /\bvip\b/i,
	club: /\bclub\s+(?:mix|edit|remix|version)\b/i,
	"extended-mix": /\bextended\s+(?:mix|edit|remix|version)\b/i,
	"radio-edit": /\bradio\s+edit\b/i,
	donk: /\bdonk\b/i,
	hardstyle: /\bhardstyle\b/i,
	hardcore: /\b(?:hardcore|frenchcore|uptempo)\b/i,
	techno: /\btechno\b/i,
	trance: /\btrance\b/i,
	house: /\bhouse\b/i,
	dubstep: /\bdubstep\b/i,
	"drum-and-bass": /\b(?:drum\s*(?:and|&|n)\s*bass|dnb)\b/i,
	"lo-fi": /\blo[ -]?fi\b/i,
	orchestral: /\borchestral\b/i,
	acoustic: /\bacoustic\b/i,
	nightcore: /\bnightcore\b/i,
	"sped-up": /\bsped[ -]?up\b/i,
	slowed: /\bslowed\b/i,
	reverb: /\breverb\b/i,
};

export type RemixType = keyof typeof remixKinds;
export const titleTagLabels: Record<TitleTag, string> = {
	cover: "Cover",
	remix: "Remix",
	edit: "Edit",
};

export const remixTypeLabels: Record<RemixType, string> = {
	bootleg: "Bootleg",
	mashup: "Mashup",
	vip: "VIP",
	club: "Club mix",
	"extended-mix": "Extended mix",
	"radio-edit": "Radio edit",
	donk: "Donk",
	hardstyle: "Hardstyle",
	hardcore: "Hardcore",
	techno: "Techno",
	trance: "Trance",
	house: "House",
	dubstep: "Dubstep",
	"drum-and-bass": "Drum and bass",
	"lo-fi": "Lo-fi",
	orchestral: "Orchestral",
	acoustic: "Acoustic",
	nightcore: "Nightcore",
	"sped-up": "Sped up",
	slowed: "Slowed",
	reverb: "Reverb",
};

export type SongClassification = {
	credits: TitleCredit[];
	tags: TitleTag[];
	remixTypes: RemixType[];
	mixNames: string[];
	versions: string[];
};

export type SongTitleMetadata = SongClassification & {
	version: number;
	sourceTitle: string;
	titles: TitleByMode;
	rawTitles: TitleByMode;
	featuredArtists: string[];
	rawFeaturedArtists: string[];
	recordingCreditVersion?: number;
	recordingMatchVersion?: number;
	checkedArtistCredits?: string[];
	coverArtists: string[];
	durationMs: number;
};

const namedMix = /\b(?:remix(?:ed)?|rmx|bootleg|mash[ -]?up|mix|edit|VIP)\b/i;
const standaloneVersion =
	/^(?:nightcore|sped[ -]?up|slowed(?:\s*(?:\+|and|&)\s*reverb)?|reverb|acoustic|orchestral|lo[ -]?fi)(?:\s+(?:ver\.?|version|cover))?$/i;
const descriptionVersion =
	/^\s*(?:remix(?:\s+type)?|mix\s+type|version|remixed by)\s*[:：]\s*([^\r\n]{1,160})$/gim;
const descriptionCover =
	/(?:^|\s)[#＃](?:歌ってみた|弾いてみた|songcover|cover)(?=$|\s|[#＃])/iu;

export function songVersions(title: string, description = "") {
	const labels = [
		...[...title.matchAll(/[（(【[]([^()（）【】[\]]{1,160})[)）】\]]/gu)].map(
			([, label]) => label,
		),
		...title.split(/\s+[-–—/|]\s+|[／｜]/u).slice(1),
	];
	const tagged = labels
		.map((label) => label.trim())
		.filter((label) => namedMix.test(label) || standaloneVersion.test(label));
	const sourceNotes = [...description.matchAll(descriptionVersion)].map(
		([, value]) => value.trim(),
	);
	const contexts = [...tagged, ...sourceNotes];
	const unbracketedType =
		/\b(?:hardstyle|hardcore|techno|trance|house|dubstep|donk|dnb|lo[ -]?fi)\s+(?:remix|bootleg|edit|mix)\b/i.exec(
			title,
		)?.[0];
	if (unbracketedType) contexts.push(unbracketedType);
	const mixNames = [
		...new Set(tagged.filter((value) => namedMix.test(value))),
	].slice(0, 12);
	const tags = new Set(detectTitleTags(title));
	if (descriptionCover.test(description)) tags.add("cover");
	if (
		contexts.some((label) =>
			/\b(?:bootleg|mash[ -]?up|remix(?:ed)?|rmx)\b/i.test(label),
		)
	)
		tags.add("remix");
	const remixTypes = (Object.keys(remixKinds) as RemixType[]).filter((kind) =>
		contexts.some((label) => remixKinds[kind].test(label)),
	);
	const versions = recordingVersion([title, ...sourceNotes].join(" "))
		.split(",")
		.filter(Boolean);
	return { tags: [...tags], remixTypes, mixNames, versions };
}

export function deriveSongTitleMetadata(
	sourceTitle: string,
	title: string,
	artist: string,
	upload: boolean,
	durationMs: number,
	description = "",
): SongTitleMetadata {
	const clean = formatTitleParts(title, "both", true, artist, upload);
	const raw = formatTitleParts(title, "both", false, artist, upload);
	const sourceParts =
		sourceTitle === title
			? clean
			: formatTitleParts(sourceTitle, "both", true, artist, upload);
	const texts = (cleaning: boolean, main: string): TitleByMode => ({
		both: (main || title).slice(0, 512),
		original: (
			formatTitleParts(title, "original", cleaning, artist, upload).main ||
			title
		).slice(0, 512),
		translation: (
			formatTitleParts(title, "translation", cleaning, artist, upload).main ||
			title
		).slice(0, 512),
	});
	const tags = songVersions(sourceTitle, description);
	const credits = [
		...new Map(
			[...clean.credits, ...sourceParts.credits].map((credit) => [
				`${credit.tag}:${credit.author?.toLowerCase() ?? ""}`,
				credit,
			]),
		).values(),
	];
	return {
		...tags,
		version: CATALOG_METADATA_VERSION,
		sourceTitle: sourceTitle.slice(0, 512),
		titles: texts(true, clean.main),
		rawTitles: texts(false, raw.main),
		featuredArtists: [...new Set([...clean.feats, ...sourceParts.feats])].slice(
			0,
			32,
		),
		rawFeaturedArtists: raw.feats.slice(0, 32),
		credits: credits.slice(0, 32),
		coverArtists: [
			...new Set([...clean.coverArtists, ...sourceParts.coverArtists]),
		].slice(0, 32),
		durationMs,
	};
}

function isTitleByMode(value: unknown): value is TitleByMode {
	if (!value || typeof value !== "object") return false;
	const titles = value as TitleByMode;
	return [titles.both, titles.original, titles.translation].every(
		(title) => typeof title === "string" && !!title,
	);
}

const strings = (value: unknown): value is string[] =>
	Array.isArray(value) && value.every((item) => typeof item === "string");

export function readSongClassification(
	value: unknown,
): SongClassification | undefined {
	if (!value || typeof value !== "object") return;
	const { credits, tags, remixTypes, mixNames, versions } =
		value as SongClassification;
	if (
		!strings(tags) ||
		!tags.every((tag) => Object.hasOwn(titleTagLabels, tag)) ||
		!strings(remixTypes) ||
		!remixTypes.every((kind) => Object.hasOwn(remixKinds, kind)) ||
		!strings(mixNames) ||
		!strings(versions) ||
		!Array.isArray(credits) ||
		!credits.every(
			(credit) =>
				credit &&
				typeof credit.tag === "string" &&
				Object.hasOwn(titleTagLabels, credit.tag) &&
				(credit.author === undefined || typeof credit.author === "string"),
		)
	)
		return;
	return { credits, tags, remixTypes, mixNames, versions };
}

export function readSongTitleMetadata(
	value: unknown,
): SongTitleMetadata | undefined {
	if (!value || typeof value !== "object") return;
	const data = value as SongTitleMetadata;
	if (
		data.version !== CATALOG_METADATA_VERSION ||
		typeof data.sourceTitle !== "string" ||
		!isTitleByMode(data.titles) ||
		!isTitleByMode(data.rawTitles) ||
		!Number.isSafeInteger(data.durationMs) ||
		data.durationMs < 0 ||
		![data.featuredArtists, data.rawFeaturedArtists, data.coverArtists].every(
			strings,
		) ||
		(data.checkedArtistCredits !== undefined &&
			!strings(data.checkedArtistCredits)) ||
		!readSongClassification(data)
	)
		return;
	return data;
}

type TitleOptions = Pick<Song, "titleLanguage" | "titleType"> & {
	alternativeTitleEntries?: readonly CatalogTitleEntry[];
};

export function songTitleParts(
	title: string,
	mode: TitleMode,
	clean: boolean,
	artist?: string,
	upload = false,
	saved?: SongTitleMetadata,
	classification?: SongClassification,
	alternativeTitles?: readonly string[],
	options?: TitleOptions,
) {
	const structured = options?.alternativeTitleEntries?.some(
		({ type }) => type !== "alias",
	);
	const aliases = options?.alternativeTitleEntries?.length
		? [
				...options.alternativeTitleEntries.map((entry) => entry.value),
				...(alternativeTitles ?? []),
			]
		: alternativeTitles;
	if (saved) {
		const titles = clean ? saved.titles : saved.rawTitles;
		return {
			main: structured
				? displayEditedSongTitle(titles.both, mode, alternativeTitles, options)
				: titles.original === titles.translation
					? displayDualLanguageAlias(titles[mode], mode, aliases)
					: titles[mode],
			feats: clean ? saved.featuredArtists : saved.rawFeaturedArtists,
			credits: clean ? (classification ?? saved).credits : [],
			coverArtists: clean ? saved.coverArtists : [],
			tags: (classification ?? saved).tags,
			remixTypes: (classification ?? saved).remixTypes,
		};
	}
	const parsed = formatTitleParts(
		title,
		structured ? "both" : mode,
		clean,
		artist,
		upload,
	);
	let main = parsed.main;
	if (structured)
		main = displayEditedSongTitle(main, mode, alternativeTitles, options);
	else if (aliases?.length) {
		const original = formatTitleParts(
			title,
			"original",
			clean,
			artist,
			upload,
		).main;
		const translation = formatTitleParts(
			title,
			"translation",
			clean,
			artist,
			upload,
		).main;
		if (original === translation)
			main = displayDualLanguageAlias(main, mode, aliases);
	}
	return {
		...parsed,
		main,
		...songVersions(title),
		...(classification && {
			...classification,
			credits: clean ? classification.credits : [],
		}),
	};
}

export function displayEditedSongTitle(
	title: string,
	mode: TitleMode,
	alternativeTitles?: readonly string[],
	options?: TitleOptions,
) {
	return resolveLocalizedName(title, mode, {
		primaryType: options?.titleType,
		primaryLanguage: options?.titleLanguage,
		entries: options?.alternativeTitleEntries,
		fallbackAliases: alternativeTitles,
	});
}

export function songDisplayTitle(
	title: string,
	mode: TitleMode,
	clean: boolean,
	artist?: string,
	upload = false,
	saved?: SongTitleMetadata,
	song?: TitleOptions &
		Pick<Song, "alternativeTitles" | "artists" | "catalogEditedAt">,
) {
	if (song?.catalogEditedAt)
		return displayEditedSongTitle(title, mode, song.alternativeTitles, song);
	// Plain display strings don't need version tags or remix classification.
	const { main, feats, credits } =
		saved ||
		song?.alternativeTitles?.length ||
		song?.alternativeTitleEntries?.length
			? songTitleParts(
					title,
					mode,
					clean,
					artist,
					upload,
					saved,
					undefined,
					song?.alternativeTitles,
					song,
				)
			: formatTitleParts(title, mode, clean, artist, upload);
	const featured = feats.map((name) => {
		const credit = findArtistCredit(name, song?.artists);
		return displayArtistName(
			credit?.name ?? name,
			mode,
			credit?.alternativeNames,
			credit?.canonicalName,
			credit,
		);
	});
	const featuring = featured.length ? ` (feat. ${joinArtists(featured)})` : "";
	const remix = remixAuthors(credits);
	return (
		main + featuring + (remix.length ? ` (${joinArtists(remix)} remix)` : "")
	);
}

export function songDisplayArtist(song: Song, mode: TitleMode) {
	if (
		!song.catalogMetadataVersion &&
		!song.catalogEditedAt &&
		!song.artists?.some(
			(credit) => credit.nameType || credit.alternativeNameEntries?.length,
		)
	)
		return song.artist;
	return song.artists?.length
		? song.artists
				.map((credit) =>
					displayArtistName(
						credit.name,
						mode,
						credit.alternativeNames,
						credit.canonicalName,
						credit,
					),
				)
				.join(", ")
		: song.artist;
}

export function catalogSongDisplayTitle(
	song: Song,
	mode: TitleMode,
	clean: boolean,
) {
	return songDisplayTitle(
		song.title,
		mode,
		clean,
		song.artist,
		song.upload,
		song.titleMetadata,
		song,
	);
}
