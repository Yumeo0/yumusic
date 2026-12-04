import { Badge } from "@/components/ui/badge";
import type { Song } from "@/lib/music/song";
import { remixTypeLabels } from "@/lib/music/song-title-metadata";
import { useCatalogTrack } from "@/lib/music/use-catalog-track";
import { joinArtists, remixAuthors, type TitleTag } from "@/lib/utils/title";
import { useFormatTitle } from "@/lib/utils/use-song-title";

const GENERIC_TAG_PATTERNS: Record<string, RegExp> = {
	cover: /\bcover(?:ed|s)?\b|[歌弾踊叩]ってみた/i,
	remix: /\bremix(?:es|ed)?\b|\brmx\b|\bbootleg\b/i,
};

const TAG_LABELS: Record<TitleTag, string> = {
	cover: "Cover",
	remix: "Remix",
	edit: "Edit",
};

/**
 * Song title with the "feat. A, B & C" tail split off (it is rendered in the
 * artist row by <ArtistLinks>) and the remixer as a muted "X remix" tail
 * after the title — a remix never gets a pill of its own. Pills remain for
 * covers and edits, showing their author when the credit carries one;
 * generic keyword pills only appear when the cleanup removed the marker from
 * the title itself, so "… (Cover Version)" shows a Cover pill.
 */
export function SongTitle({
	title,
	artist,
	keepTitle,
	song,
}: {
	title: string;
	artist?: string;
	/** Preserve ambiguous artist-title pairs on uploader videos. */
	keepTitle?: boolean;
	song?: Song;
}) {
	const formatTitle = useFormatTitle();
	const track = useCatalogTrack(song?.id);
	const saved = track?.titleMetadata ?? song?.titleMetadata;
	const edited = !!(track?.editedAt || song?.catalogEditedAt);
	const { main, credits, tags, remixTypes } = edited
		? {
				main: track?.editedAt ? track.title : title,
				credits: saved?.credits ?? [],
				tags: saved?.tags ?? [],
				remixTypes: saved?.remixTypes ?? [],
			}
		: formatTitle(title, artist, keepTitle, saved);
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
		...credits.map((credit) => credit.tag),
		...generic,
	].filter((tag) => tag !== "remix");
	if (pills.length === 0 && !remix && !edited) return <>{main}</>;
	return (
		<>
			{main}
			{remix && <span className="text-muted-foreground"> {remix}</span>}
			{pills.length > 0 && " "}
			{pills.map((pill, i) => (
				<span
					className="mr-0.5 inline-block rounded border border-foreground/15 px-1 align-middle font-mono text-[9px] leading-3.5 tracking-wider text-muted-foreground uppercase"
					data-motion-fixed
					// biome-ignore lint/suspicious/noArrayIndexKey: pill tags may repeat
					key={`${pill}-${i}`}
				>
					{TAG_LABELS[pill]}
					{credits.find((credit) => credit.tag === pill)?.author &&
						` · ${credits.find((credit) => credit.tag === pill)?.author}`}
				</span>
			))}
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
