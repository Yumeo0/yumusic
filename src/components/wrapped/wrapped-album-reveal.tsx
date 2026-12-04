import { ArrowLeft, ArrowLeftRight, ArrowRight, Disc3 } from "lucide-react";
import {
	type CSSProperties,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useState,
} from "react";
import { Button } from "@/components/ui/button";
import { prefersReducedMotion } from "@/lib/motion/spring";
import type { TitleMode } from "@/lib/utils/title";
import { wrappedAlbumSleeveCovers } from "@/lib/wrapped/artwork";
import {
	type WrappedArtworkColors,
	wrappedArtworkTheme,
	wrappedCoverColor,
} from "@/lib/wrapped/colors";
import {
	wrappedCreditFormatter,
	wrappedListeningLabel,
	wrappedTitleLabel,
	wrappedTrackLabel,
} from "@/lib/wrapped/display";
import type { WrappedRecap } from "@/lib/wrapped/recap";
import { wrappedRevealLimits } from "@/lib/wrapped/story";
import { useWrappedRevealSwipe } from "./use-wrapped-reveal-swipe";
import { whole } from "./wrapped-chart";
import { WrappedCover } from "./wrapped-cover";
import "./wrapped-album-reveal.css";

export function WrappedAlbumReveal({
	active,
	artworkColors,
	compact,
	recap,
	titleMode,
	onPreviewChange,
	onComplete,
}: {
	active: boolean;
	artworkColors: WrappedArtworkColors;
	compact?: boolean;
	recap: WrappedRecap;
	titleMode: TitleMode;
	onPreviewChange?: (id: string, playing: boolean) => void;
	onComplete: () => void;
}) {
	const { albums, songs } = recap;
	const tracks = useMemo(
		() => new Map(songs.map((song) => [song.id, song])),
		[songs],
	);
	const sleeves = useMemo(
		() => albums.slice(0, wrappedRevealLimits.albums).reverse(),
		[albums],
	);
	const artistCredit = useMemo(
		() => wrappedCreditFormatter(recap.artists, titleMode),
		[recap.artists, titleMode],
	);
	const [leaving, setLeaving] = useState(false);
	const { index, move, swipe } = useWrappedRevealSwipe({
		active,
		count: sleeves.length,
		dragDistance: (element) =>
			Math.min(element.getBoundingClientRect().width * 0.26, 144),
		overshoot: true,
		onComplete: () => setLeaving(true),
	});
	const reveal = swipe.ref;
	const album = sleeves[index];
	const reportAlbum = useEffectEvent((id: string) =>
		onPreviewChange?.(id, true),
	);
	const finish = useEffectEvent(onComplete);
	useLayoutEffect(() => {
		if (active) reveal.current?.setAttribute("data-entered", "");
	}, [active, reveal]);
	useLayoutEffect(() => {
		if (active && album) reportAlbum(album.id);
	}, [active, album]);
	useEffect(() => {
		if (!leaving) return;
		if (!active || prefersReducedMotion()) {
			finish();
			return;
		}
		const timer = window.setTimeout(finish, 260);
		return () => window.clearTimeout(timer);
	}, [active, leaving]);
	if (!album) return null;

	const rank = sleeves.length - index;
	const favorite = album.favoriteId ? tracks.get(album.favoriteId) : undefined;
	const topSongs = Array.isArray(album.topTracks)
		? album.topTracks.slice(0, 3).flatMap((entry) => {
				const song = entry && tracks.get(entry.id);
				if (!song || !Number.isFinite(entry.count)) return [];
				return [
					{
						id: entry.id,
						label: wrappedTrackLabel(song, titleMode),
						count: entry.count,
					},
				];
			})
		: [];
	const favoriteLabel = favorite
		? wrappedTrackLabel(favorite, titleMode)
		: album.favorite && wrappedTitleLabel(album.favorite, titleMode);
	const swipeHint =
		rank === 1
			? "Swipe left for rankings"
			: index === 0
				? "Swipe left for the next album"
				: "Swipe to browse albums";
	const SwipeIcon = rank === 1 || index === 0 ? ArrowLeft : ArrowLeftRight;
	const fallbackArt = (
		<Disc3
			aria-hidden="true"
			className="wrapped-album-reveal-disc"
			strokeWidth={0.75}
		/>
	);

	return (
		<section
			{...(leaving ? { ref: reveal, "data-ranking-reveal": "" } : swipe)}
			aria-keyshortcuts="ArrowLeft ArrowRight"
			aria-label="Top albums countdown"
			className="wrapped-story-frame wrapped-album-reveal"
			data-leaving={leaving || undefined}
			tabIndex={compact && !leaving ? 0 : -1}
		>
			<div className="wrapped-album-reveal-art">
				<div className="wrapped-album-reveal-deck">
					{sleeves.map((item, position) => {
						const [cover, fallback] = wrappedAlbumSleeveCovers(
							item,
							item.favoriteId ? tracks.get(item.favoriteId) : undefined,
						);
						const color = wrappedCoverColor(artworkColors, cover, fallback);
						const sleeveRank = sleeves.length - position;
						const credit = item.credit && artistCredit(item.credit);
						const title = wrappedTitleLabel(
							item.label,
							titleMode,
							item.alternateName,
						);
						return (
							<div
								aria-hidden={position !== index || undefined}
								className="wrapped-album-reveal-sleeve"
								data-rank={sleeveRank}
								key={item.id}
								style={
									{
										"--sleeve-index": position,
										"--story-cover-color": "initial",
										...wrappedArtworkTheme(color)?.style,
									} as CSSProperties
								}
							>
								<figure className="wrapped-album-reveal-sleeve-face">
									<figcaption className="wrapped-album-reveal-title">
										<p className="wrapped-album-reveal-place">
											#{sleeveRank} album
										</p>
										<h1 className="wrapped-story-headline" title={title}>
											{title}
										</h1>
										{credit && (
											<p className="wrapped-album-reveal-credit" title={credit}>
												{credit}
											</p>
										)}
									</figcaption>
									{sleeveRank <= 3 && (
										<span
											aria-hidden="true"
											className="wrapped-album-reveal-effect"
										/>
									)}
									<div className="wrapped-album-reveal-cover">
										{cover ? (
											<WrappedCover
												className="wrapped-cover-image"
												fallback={
													fallback ? (
														<WrappedCover
															className="wrapped-cover-image"
															fallback={fallbackArt}
															selected
															src={fallback}
														/>
													) : (
														fallbackArt
													)
												}
												selected
												src={cover}
											/>
										) : (
											fallbackArt
										)}
									</div>
								</figure>
							</div>
						);
					})}
				</div>
			</div>
			<div className="wrapped-album-reveal-copy">
				<p aria-atomic="true" aria-live="polite" className="sr-only">
					#{rank} album,{" "}
					{wrappedTitleLabel(album.label, titleMode, album.alternateName)}
				</p>
				<div className="wrapped-album-reveal-detail" key={album.id}>
					<ul
						aria-label="Album listening stats"
						className="wrapped-album-reveal-stats"
					>
						<li>{wrappedListeningLabel(album)}</li>
						<li>
							{whole.format(album.count)} {album.count === 1 ? "play" : "plays"}
						</li>
						<li>
							{whole.format(album.tracks)}{" "}
							{album.tracks === 1 ? "song" : "songs"}
						</li>
					</ul>
					{topSongs.length > 0 ? (
						<div className="wrapped-album-reveal-songs">
							<h2>{topSongs.length === 1 ? "Top song" : "Top songs"}</h2>
							<ol>
								{topSongs.map(({ count, id, label }) => (
									<li key={id}>
										<span title={label}>{label}</span>
										<span>
											{whole.format(count)} {count === 1 ? "play" : "plays"}
										</span>
									</li>
								))}
							</ol>
						</div>
					) : favoriteLabel ? (
						<div className="wrapped-album-reveal-songs">
							<h2>Top song</h2>
							<p title={favoriteLabel}>{favoriteLabel}</p>
						</div>
					) : null}
				</div>
				<div className="wrapped-album-reveal-navigation">
					<div aria-hidden="true" className="wrapped-album-reveal-positions">
						{sleeves.map(({ id }, position) => (
							<span data-current={position === index || undefined} key={id} />
						))}
					</div>
					{compact ? (
						<p className="wrapped-album-reveal-swipe-hint">
							<SwipeIcon aria-hidden="true" /> {swipeHint}
						</p>
					) : (
						<nav
							aria-label="Album navigation"
							className="wrapped-album-reveal-actions"
						>
							<Button
								aria-label="Previous album"
								disabled={index === 0 || leaving}
								onClick={() => move(-1)}
								size="icon-lg"
								type="button"
								variant="outline"
							>
								<ArrowLeft aria-hidden="true" />
							</Button>
							<Button
								aria-disabled={leaving || undefined}
								onClick={() => !leaving && move(1)}
								size="lg"
								type="button"
							>
								{rank === 1 ? "See album rankings" : "Next album"}
								<ArrowRight aria-hidden="true" data-icon="inline-end" />
							</Button>
						</nav>
					)}
				</div>
			</div>
		</section>
	);
}
