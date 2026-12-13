import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Fragment } from "react";
import { useNavigate } from "react-router-dom";
import { isPublishedCatalogTrack } from "@/lib/music/catalog";
import { provisionalArtistCredits } from "@/lib/music/catalog-song";
import type { Song } from "@/lib/music/song";
import type { SongArtistRole } from "@/lib/music/song-artist-role";
import { useCatalogTrack } from "@/lib/music/use-catalog-track";
import { closeNowPlaying } from "@/lib/player/player-ui";
import { useSettings } from "@/lib/stores/settings";
import { showToast } from "@/lib/stores/toast";
import { displayArtistName } from "@/lib/utils/title";
import { cn } from "@/lib/utils/utils";

function ArtistLink({
	id,
	musicbrainzId,
	name,
	className,
}: {
	id?: string;
	musicbrainzId?: string;
	name: string;
	className?: string;
}) {
	const navigate = useNavigate();
	if (!id && musicbrainzId) {
		const url = `https://musicbrainz.org/artist/${musicbrainzId}`;
		return (
			<a
				aria-label={`${name} on MusicBrainz`}
				className={cn(
					"underline-offset-2 transition-colors hover:text-foreground hover:underline",
					className,
				)}
				href={url}
				onClick={(e) => {
					e.stopPropagation();
					if (isTauri()) {
						e.preventDefault();
						void openUrl(url).catch(() =>
							showToast("Could not open MusicBrainz"),
						);
					}
				}}
				rel="noreferrer"
				target="_blank"
			>
				{name}
			</a>
		);
	}
	if (!id) return <span className={className}>{name}</span>;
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
			{name}
		</a>
	);
}

export function creditSeparator(
	role: SongArtistRole | undefined,
	previous?: { role?: SongArtistRole },
) {
	if (role !== "featured") return previous ? ", " : "";
	if (previous?.role === "featured") return " & ";
	return previous ? " feat. " : "feat. ";
}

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
	const [{ titleMode }] = useSettings();
	const track = useCatalogTrack(song.id, song.title);
	const published = isPublishedCatalogTrack(track);
	const credits = (
		published ? track.credits : provisionalArtistCredits(song)
	).map((credit) => ({
		...credit,
		label: displayArtistName(
			credit.name,
			titleMode,
			credit.alternativeNames,
			credit.canonicalName,
			credit,
		),
	}));
	const artist = (published && track.artistCredit) || "Unknown Artist";
	return (
		<>
			{showType && "Song · "}
			<span
				title={
					credits.length ? credits.map(({ label }) => label).join(", ") : artist
				}
			>
				{credits.length ? (
					credits.map((credit, index) => {
						const separator = creditSeparator(credit.role, credits[index - 1]);
						return (
							// biome-ignore lint/suspicious/noArrayIndexKey: a catalog can repeat a credit
							<Fragment key={`${credit.name}-${credit.youtubeId}-${index}`}>
								{separator}
								<ArtistLink
									className={className}
									id={interactive ? credit.youtubeId : undefined}
									musicbrainzId={interactive ? credit.musicbrainzId : undefined}
									name={credit.label}
								/>
							</Fragment>
						);
					})
				) : (
					<span className={className}>{artist}</span>
				)}
			</span>
		</>
	);
}
