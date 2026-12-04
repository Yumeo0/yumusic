import { Fragment } from "react";
import { useNavigate } from "react-router-dom";
import type { Song } from "@/lib/music/song";
import { knownSongArtistChannel } from "@/lib/music/song-enrichment";
import { useCatalogTrack } from "@/lib/music/use-catalog-track";
import { closeNowPlaying } from "@/lib/player/player-ui";
import {
	creditedVideoArtist,
	formatArtistName,
	mergeArtistNames,
} from "@/lib/utils/title";
import { useFormatTitle } from "@/lib/utils/use-song-title";
import { cn } from "@/lib/utils/utils";
import { artistSubtitle } from "@/lib/youtube/youtube.utils";

interface ArtistLinkProps {
	interactive?: boolean;
	id?: string;
	name: string;
	className?: string;
}

/**
 * Clickable artist name that opens the artist page (closing the fullscreen
 * lyrics view). Renders as plain text when no channel id is known.
 * Anchor-based so it can live inside other buttons without invalid nesting
 * (navigation goes through the hash router).
 */
export function ArtistLink({
	id,
	name,
	className,
	interactive = true,
}: ArtistLinkProps) {
	const navigate = useNavigate();
	const displayName = formatArtistName(name);

	if (!id || !interactive) {
		return <span className={className}>{displayName}</span>;
	}

	return (
		<a
			className={cn(
				"cursor-pointer underline-offset-2 transition-colors hover:text-foreground hover:underline",
				className,
			)}
			href={`#/artist/${id}`}
			onClick={(e) => {
				e.preventDefault();
				e.stopPropagation();
				closeNowPlaying();
				navigate(`/artist/${id}`);
			}}
		>
			{displayName}
		</a>
	);
}

/** Folds a name for duplicate comparison: lowercase, trimmed. */
function foldName(name: string): string {
	return name.trim().toLowerCase();
}

/**
 * Renders every artist of a song as its own clickable link, followed by the
 * "feat. …" credit parsed from the title and the cover performers parsed from
 * a cover credit ("… /Cover A/B"). Featured names already present in the
 * artist list are skipped so the row never repeats a name.
 */
export function ArtistLinks({
	song,
	className,
	showType = false,
	interactive = true,
}: {
	song: Song;
	className?: string;
	showType?: boolean;
	interactive?: boolean;
}) {
	const formatTitle = useFormatTitle();
	const track = useCatalogTrack(song.id);
	const saved = track?.titleMetadata ?? song.titleMetadata;
	const catalogArtists = track?.credits.map(({ name, youtubeId: id }) => ({
		name,
		id,
	}));
	const corrected =
		(track?.editedAt ? catalogArtists : undefined) ??
		(song.catalogEditedAt ? song.artists : undefined);
	if (corrected?.length)
		return (
			<>
				{showType && "Song · "}
				{corrected.map((credit, index) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: ordered credits can repeat
					<Fragment key={`${credit.id ?? credit.name}-${index}`}>
						{index > 0 && ", "}
						<ArtistLink
							{...credit}
							className={className}
							interactive={interactive}
						/>
					</Fragment>
				))}
			</>
		);
	const cleanCredit = (artist: { name: string; id?: string }) => ({
		...artist,
		name: artist.id ? artist.name : artistSubtitle(artist.name),
	});
	const { feats, coverArtists } = formatTitle(
		song.title,
		song.artist,
		song.upload,
		saved,
	);
	const featureNames = new Set(
		feats.map((name) => foldName(formatArtistName(name))),
	);
	const allCredits = (
		saved && catalogArtists?.length ? catalogArtists : (song.artists ?? [])
	)
		.map(cleanCredit)
		.map((credit) => ({
			...credit,
			id: credit.id ?? knownSongArtistChannel(song, credit.name),
		}))
		.filter((a) => a.name);
	const list = saved
		? allCredits.filter(
				(credit, index) =>
					index === 0 ||
					!featureNames.has(foldName(formatArtistName(credit.name))),
			)
		: allCredits;
	const videoArtist = saved ? null : creditedVideoArtist(song);
	const primaries = videoArtist
		? [videoArtist]
		: list.length > 0
			? list
			: [cleanCredit({ name: song.artist, id: song.artistId })];
	// Cover performers render after the song's own artists. Cross-script duplicates ("Minato Aqua" /
	// "湊あくあ") merge to the original-script name; placeholder credits
	// ("Unknown Artist") step aside when there are real names to show.
	const covers = coverArtists.filter((name) => name.trim() !== "");
	const isPlaceholder = (name: string) =>
		name.trim() === "" || /^unknown artist$/i.test(name.trim());
	const merged = mergeArtistNames(primaries, covers);
	const hasRealPrimary = primaries.some((a) => !isPlaceholder(a.name));
	const artists = hasRealPrimary
		? merged
		: merged.filter((a) => !isPlaceholder(a.name));
	if (artists.length === 0) artists.push({ name: "Unknown Artist" });
	const known = new Set<string>();
	for (const artist of artists) {
		known.add(foldName(artist.name));
		for (const part of artist.name.split(/[,，&]/)) known.add(foldName(part));
	}
	const extras = feats.filter((feat) => !known.has(foldName(feat)));
	/** Prefer the catalog's channel and reuse the song's channel when needed. */
	const creditId = (name: string): string | undefined => {
		const wanted = foldName(formatArtistName(name));
		return (
			allCredits.find(
				(credit) =>
					credit.id && foldName(formatArtistName(credit.name)) === wanted,
			)?.id ?? knownSongArtistChannel(song, name)
		);
	};

	return (
		<>
			{showType && "Song · "}
			{artists.map((a, i) => (
				<span
					// biome-ignore lint/suspicious/noArrayIndexKey: artists may repeat names
					key={`${a.id ?? "na"}-${a.name}-${i}`}
				>
					<ArtistLink
						className={className}
						id={a.id ?? creditId(a.name)}
						interactive={interactive}
						name={a.name}
					/>
					{i < artists.length - 1 ? ", " : ""}
				</span>
			))}
			{extras.length > 0 && (
				<span className="text-muted-foreground/70">
					{artists.length > 0 ? " " : ""}
					feat.{" "}
					{extras.map((feat, index) => (
						<Fragment
							// biome-ignore lint/suspicious/noArrayIndexKey: featured names may repeat
							key={`${feat}-${index}`}
						>
							{index === 0 ? "" : index === extras.length - 1 ? " & " : ", "}
							<ArtistLink
								id={creditId(feat)}
								interactive={interactive}
								name={feat}
							/>
						</Fragment>
					))}
				</span>
			)}
		</>
	);
}
