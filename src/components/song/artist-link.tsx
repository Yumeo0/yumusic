import { Fragment } from "react";
import { useNavigate } from "react-router-dom";
import type { Song } from "@/lib/music/song";
import { knownSongArtistChannel } from "@/lib/music/song-enrichment";
import { useCatalogTrack } from "@/lib/music/use-catalog-track";
import { closeNowPlaying } from "@/lib/player/player-ui";
import {
	creditedVideoArtist,
	findArtistCredit,
	formatArtistName,
	mergeArtistNames,
} from "@/lib/utils/title";
import {
	useArtistDisplayName,
	useFormatTitle,
} from "@/lib/utils/use-song-title";
import { cn } from "@/lib/utils/utils";
import { artistSubtitle } from "@/lib/youtube/youtube.utils";

interface ArtistLinkProps {
	interactive?: boolean;
	id?: string;
	name: string;
	canonicalName?: string;
	alternativeNames?: string[];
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
	canonicalName,
	alternativeNames,
	className,
	interactive = true,
}: ArtistLinkProps) {
	const navigate = useNavigate();
	const displayName = useArtistDisplayName(
		name,
		id,
		alternativeNames,
		canonicalName,
	);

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

const creditNameKey = (name: string) =>
	formatArtistName(name).trim().normalize("NFC").toLowerCase();

/**
 * Renders every artist of a song as its own clickable link, followed by the
 * featured credits and any cover performers from the source title.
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
	const catalogArtists = track?.credits.map(
		({ name, canonicalName, youtubeId: id, role, alternativeNames }) => ({
			name,
			canonicalName,
			id,
			role,
			alternativeNames,
		}),
	);
	const corrected =
		(track?.editedAt ? catalogArtists : undefined) ??
		(song.catalogEditedAt ? song.artists : undefined);
	const cleanCredit = (artist: NonNullable<Song["artists"]>[number]) => ({
		...artist,
		name: artist.id ? artist.name : artistSubtitle(artist.name),
	});
	const { feats, coverArtists } = formatTitle(
		song.title,
		song.artist,
		song.upload,
		saved,
	);
	const manual = !!corrected?.length;
	const allCredits = manual
		? corrected
		: (catalogArtists?.length &&
			(saved || catalogArtists.some(({ role }) => role))
				? catalogArtists
				: (song.artists ?? [])
			)
				.map(cleanCredit)
				.map((credit) => ({
					...credit,
					id: credit.id ?? knownSongArtistChannel(song, credit.name),
				}))
				.filter((credit) => credit.name);
	const featureNames = feats.map(
		(name) => findArtistCredit(name, allCredits)?.name ?? name,
	);
	const sourceFeatureKeys = new Set(featureNames.map(creditNameKey));
	const featured = new Map<string, string>();
	const list = allCredits.filter(({ name, role }, index) => {
		const key = creditNameKey(name);
		if (
			role === "featured" ||
			(!role && (saved || manual) && index > 0 && sourceFeatureKeys.has(key))
		) {
			featured.set(key, name);
			return false;
		}
		return true;
	});
	const videoArtist =
		manual || saved || allCredits.some(({ role }) => role)
			? null
			: creditedVideoArtist(song);
	const primaries = videoArtist
		? [videoArtist]
		: allCredits.length > 0
			? list
			: [cleanCredit({ name: song.artist, id: song.artistId })];
	// Cover performers render after the song's own artists. Cross-script duplicates ("Minato Aqua" /
	// "湊あくあ") merge to the original-script name; placeholder credits
	// ("Unknown Artist") step aside when there are real names to show.
	const covers = manual
		? []
		: coverArtists.filter(
				(name) => name.trim() !== "" && !featured.has(creditNameKey(name)),
			);
	const isPlaceholder = (name: string) =>
		name.trim() === "" || /^unknown artist$/i.test(name.trim());
	const merged = manual ? primaries : mergeArtistNames(primaries, covers);
	const hasRealPrimary = primaries.some((a) => !isPlaceholder(a.name));
	const artists = hasRealPrimary
		? merged
		: merged.filter((a) => !isPlaceholder(a.name));
	if (artists.length === 0 && featured.size === 0)
		artists.push({ name: "Unknown Artist" });
	const known = new Set<string>();
	for (const artist of artists) {
		known.add(creditNameKey(artist.name));
		for (const part of artist.name.split(/[,，&]/))
			known.add(creditNameKey(part));
	}
	if (!manual)
		for (const name of featureNames) {
			const key = creditNameKey(name);
			if (!featured.has(key)) featured.set(key, name);
		}
	const extras = [...featured]
		.filter(([key]) => !known.has(key))
		.map(([, name]) => name);
	/** Prefer the catalog's channel and reuse the song's channel when needed. */
	const creditId = (name: string): string | undefined => {
		const wanted = creditNameKey(name);
		return (
			allCredits.find(
				(credit) => credit.id && creditNameKey(credit.name) === wanted,
			)?.id ?? (manual ? undefined : knownSongArtistChannel(song, name))
		);
	};
	const displayCredit = (name: string, id?: string) =>
		findArtistCredit(name, allCredits, id) ??
		(id ? allCredits.find((credit) => credit.id === id) : undefined);

	return (
		<>
			{showType && "Song · "}
			{artists.map((a, i) => {
				const id = a.id ?? (manual ? undefined : creditId(a.name));
				const credit = displayCredit(a.name, id);
				return (
					<span
						// biome-ignore lint/suspicious/noArrayIndexKey: artists may repeat names
						key={`${a.id ?? "na"}-${a.name}-${i}`}
					>
						<ArtistLink
							alternativeNames={credit?.alternativeNames}
							canonicalName={credit?.canonicalName}
							className={className}
							id={id}
							interactive={interactive}
							name={a.name}
						/>
						{i < artists.length - 1 ? ", " : ""}
					</span>
				);
			})}
			{extras.length > 0 && (
				<span className="text-muted-foreground/70">
					{artists.length > 0 ? " " : ""}
					feat.{" "}
					{extras.map((feat, index) => {
						const id = creditId(feat);
						const credit = displayCredit(feat, id);
						return (
							<Fragment
								// biome-ignore lint/suspicious/noArrayIndexKey: featured names may repeat
								key={`${feat}-${index}`}
							>
								{index === 0 ? "" : index === extras.length - 1 ? " & " : ", "}
								<ArtistLink
									alternativeNames={credit?.alternativeNames}
									canonicalName={credit?.canonicalName}
									id={id}
									interactive={interactive}
									name={feat}
								/>
							</Fragment>
						);
					})}
				</span>
			)}
		</>
	);
}
