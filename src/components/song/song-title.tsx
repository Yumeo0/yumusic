import { Badge } from "@/components/ui/badge";
import { applyCatalogSong } from "@/lib/music/catalog-song";
import type { Song } from "@/lib/music/song";
import {
	displayEditedSongTitle,
	remixTypeLabels,
	type SongClassification,
	songTitleParts,
	titleTagLabels,
} from "@/lib/music/song-title-metadata";
import { useCatalogTrack } from "@/lib/music/use-catalog-track";
import { useSettings } from "@/lib/stores/settings";
import { joinArtists, remixAuthors, type TitleTag } from "@/lib/utils/title";

const GENERIC_TAG_PATTERNS: Record<string, RegExp> = {
	cover: /\bcover(?:ed|s)?\b|[歌弾踊叩]ってみた/i,
	remix: /\bremix(?:es|ed)?\b|\brmx\b|\bbootleg\b/i,
};

/**
 * Song title with the "feat. A, B & C" tail split off (it is rendered in the
 * artist row by <ArtistLinks>) and the remixer as a muted "X remix" tail
 * after the title — a remix never gets a pill of its own. Pills remain for
 * covers and edits, showing their author when the credit carries one;
 * generic keyword pills only appear when the cleanup removed the marker from
 * the title itself, so "… (Cover Version)" shows a Cover pill.
 */
export function SongTitle({ song }: { song: Song }) {
	const [{ titleMode, cleanTitles, developerMode, showEditedBadge }] =
		useSettings();
	const track = useCatalogTrack(song.id, song.title);
	const published = applyCatalogSong(song, track);
	const {
		title,
		artist,
		upload,
		titleMetadata: saved,
		alternativeTitles,
		classificationOverride,
		catalogEditedAt,
	} = published;
	const classification = classificationOverride ?? saved;
	const edited = !!catalogEditedAt;
	const { main, credits, tags, remixTypes } = edited
		? {
				main: displayEditedSongTitle(
					title,
					titleMode,
					alternativeTitles,
					published,
				),
				credits: classification?.credits ?? [],
				tags: classification?.tags ?? [],
				remixTypes: classification?.remixTypes ?? [],
			}
		: songTitleParts(
				title,
				titleMode,
				cleanTitles,
				artist,
				upload,
				saved,
				undefined,
				alternativeTitles,
				published,
			);
	return (
		<SongTitlePreview
			credits={credits}
			edited={edited && developerMode && showEditedBadge}
			main={main}
			remixTypes={remixTypes}
			tags={tags}
		/>
	);
}

export function SongTitlePreview({
	main,
	credits,
	tags,
	remixTypes,
	edited,
}: Pick<SongClassification, "credits" | "tags" | "remixTypes"> & {
	main: string;
	edited?: boolean;
}) {
	const remixAuthorsLabel = joinArtists(remixAuthors(credits));
	const typeLabel = remixTypes
		.map((type) => remixTypeLabels[type])
		.filter((label) => !main.toLowerCase().includes(label.toLowerCase()))
		.join(" / ");
	const isRemix =
		tags.includes("remix") || credits.some((credit) => credit.tag === "remix");
	const remix =
		remixAuthorsLabel && !typeLabel
			? `${remixAuthorsLabel} remix`
			: !GENERIC_TAG_PATTERNS.remix.test(main) && (isRemix || typeLabel)
				? [remixAuthorsLabel, typeLabel || "Remix"].filter(Boolean).join(" · ")
				: "";
	const generic = tags.filter(
		(tag) =>
			!credits.some((credit) => credit.tag === tag) &&
			!GENERIC_TAG_PATTERNS[tag]?.test(main),
	);
	const pills: TitleTag[] = [
		...new Set([...credits.map((credit) => credit.tag), ...generic]),
	].filter((tag) => tag !== "remix");
	return (
		<>
			{main}
			{remix && <span className="text-muted-foreground"> {remix}</span>}
			{pills.length > 0 && " "}
			{pills.map((pill) => {
				const authors = joinArtists(
					credits.flatMap(({ tag, author }) =>
						tag === pill && author ? [author] : [],
					),
				);
				return (
					<span
						className="mr-0.5 inline-block rounded border border-foreground/15 px-1 align-middle font-mono text-[9px] leading-3.5 tracking-wider text-muted-foreground uppercase"
						data-motion-fixed
						key={pill}
					>
						{titleTagLabels[pill]}
						{authors && ` · ${authors}`}
					</span>
				);
			})}
			{edited && (
				<>
					{" "}
					<Badge data-motion-fixed variant="outline">
						Edited
					</Badge>
				</>
			)}
		</>
	);
}
