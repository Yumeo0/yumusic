import { ArrowLeft, ArrowRight } from "lucide-react";
import {
	type CSSProperties,
	useCallback,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Button } from "@/components/ui/button";
import { prefersReducedMotion } from "@/lib/motion/spring";
import type { TitleMode } from "@/lib/utils/title";
import {
	type WrappedArtworkColors,
	wrappedArtworkTheme,
} from "@/lib/wrapped/colors";
import {
	wrappedArtistNames,
	wrappedListeningLabel,
	wrappedNamesForMode,
	wrappedTitleLabel,
	wrappedTrackLabel,
} from "@/lib/wrapped/display";
import type { RankedEntity, Track, WrappedRecap } from "@/lib/wrapped/recap";
import { wrappedRevealLimits } from "@/lib/wrapped/story";
import { useWrappedRevealSwipe } from "./use-wrapped-reveal-swipe";
import { WrappedArtistPack } from "./wrapped-artist-pack";
import { WrappedCover } from "./wrapped-cover";
import "./wrapped-artist-reveal.css";

const whole = new Intl.NumberFormat();
const exitDuration = 280;
const flipDuration = 740;
const flipDelay = 240;

function ArtistCard({
	active,
	artist,
	artworkColors,
	favorite,
	order,
	rank,
	titleMode,
	turned,
	revealed,
}: {
	active: boolean;
	artist: RankedEntity;
	artworkColors: WrappedArtworkColors;
	favorite?: Track;
	order: number;
	rank: number;
	titleMode: TitleMode;
	turned: boolean;
	revealed: boolean;
}) {
	const { name, alternate } = wrappedNamesForMode(
		wrappedArtistNames(artist),
		titleMode,
	);
	const favoriteTitle = favorite
		? wrappedTrackLabel(favorite, titleMode)
		: artist.favorite && wrappedTitleLabel(artist.favorite, titleMode);
	const duration = wrappedListeningLabel(artist);
	const fallback = (
		<span className="wrapped-artist-card-initial">{Array.from(name)[0]}</span>
	);
	const theme =
		artist.cover && wrappedArtworkTheme(artworkColors.get(artist.cover)?.[0]);
	const hidden = !active || (rank === 1 && !revealed);
	return (
		<article
			aria-hidden={hidden}
			className="wrapped-artist-card"
			data-featured={active || undefined}
			data-rank={rank}
			data-turned={(rank === 1 && turned) || undefined}
			style={
				{
					...(theme ? theme.style : undefined),
					"--card-order": order,
				} as CSSProperties
			}
		>
			<div className="wrapped-artist-card-turn">
				{rank === 1 && (
					<div aria-hidden="true" className="wrapped-artist-card-blank" />
				)}
				<div className="wrapped-artist-card-face">
					<div aria-hidden="true" className="wrapped-artist-card-photo">
						{artist.cover ? (
							<WrappedCover fallback={fallback} src={artist.cover} />
						) : (
							fallback
						)}
					</div>
					<span className="wrapped-artist-card-rank">#{rank}</span>
					<div className="wrapped-artist-card-copy">
						<h2
							className="line-clamp-2"
							data-long-name={name.length > 23 || undefined}
							title={name}
						>
							{name}
						</h2>
						{alternate && (
							<p
								className="truncate wrapped-artist-card-alternate"
								title={alternate}
							>
								{alternate}
							</p>
						)}
						<dl>
							<div>
								<dt>Listening time</dt>
								<dd title={duration}>{duration.replace(/ listened$/, "")}</dd>
							</div>
							{favoriteTitle && (
								<div>
									<dt>Top song</dt>
									<dd title={favoriteTitle}>{favoriteTitle}</dd>
								</div>
							)}
						</dl>
					</div>
				</div>
			</div>
		</article>
	);
}

export function WrappedArtistReveal({
	active,
	artworkColors,
	compact,
	recap,
	titleMode,
	onComplete,
	onPreviewChange,
}: {
	active: boolean;
	artworkColors: WrappedArtworkColors;
	compact: boolean;
	recap: WrappedRecap;
	titleMode: TitleMode;
	onComplete: () => void;
	onPreviewChange: (id: string, playing: boolean) => void;
}) {
	const [stage, setStage] = useState<"count" | "pack" | "cards" | "exit">(
		"count",
	);
	const cards = useMemo(
		() => recap.artists.slice(0, wrappedRevealLimits.artists).reverse(),
		[recap.artists],
	);
	const tracks = useMemo(
		() => new Map(recap.songs.map((song) => [song.id, song])),
		[recap.songs],
	);
	const deck = useRef<HTMLDivElement>(null);
	const grip = useRef<HTMLButtonElement>(null);
	const deckLayout = useRef<{
		cards: HTMLElement[];
		pitch: number;
		scale: number;
	}>(null);
	const presented = useRef(0);
	const [turned, setTurned] = useState(false);
	const [revealed, setRevealed] = useState(false);
	const finish = useEffectEvent(onComplete);
	const reportPreview = useEffectEvent(onPreviewChange);
	const presentDeck = useCallback((position: number) => {
		presented.current = position;
		const layout = deckLayout.current;
		if (!layout) return;
		// Move the card layers directly without updating styles throughout their contents.
		for (const [order, card] of layout.cards.entries()) {
			const offset = order - position;
			const depth = Math.max(0, Math.min(3, offset));
			const slide = Math.min(0, Math.max(-1.3, offset));
			card.style.transform = `translate3d(${slide * layout.pitch + depth * 6}px, ${-depth * 6 - slide * 11}px, 0) rotate(${slide * 12 + depth}deg) scale(${1 - depth * 0.019})`;
		}
	}, []);
	const { index, move, swipe } = useWrappedRevealSwipe({
		count: stage === "cards" ? cards.length : 0,
		active,
		dragDistance: (element) =>
			deckLayout.current
				? deckLayout.current.pitch * deckLayout.current.scale
				: element.clientWidth,
		presentPosition: presentDeck,
		response: 0.22,
		onComplete: () => {
			if (!revealed) return;
			if (prefersReducedMotion()) onComplete();
			else setStage("exit");
		},
	});
	const count = recap.artists.length;
	const last = index === cards.length - 1;
	const artist = cards[index];
	const artistId = artist?.id;

	useLayoutEffect(() => {
		if (stage !== "cards" && stage !== "exit") return;
		const element = deck.current;
		const viewport = swipe.ref.current?.closest(".wrapped-story-viewport");
		if (!element || !viewport) return;
		const cards = Array.from(
			element.querySelectorAll<HTMLElement>(".wrapped-artist-card"),
		);
		const measure = () => {
			const width = element.getBoundingClientRect().width;
			if (!width || !element.offsetWidth) return;
			const scale = width / element.offsetWidth;
			deckLayout.current = {
				cards,
				pitch: (viewport.clientWidth + width) / (2 * scale) + 32,
				scale,
			};
			presentDeck(presented.current);
		};
		const observer = new ResizeObserver(measure);
		observer.observe(element);
		observer.observe(viewport);
		measure();
		return () => {
			observer.disconnect();
			deckLayout.current = null;
		};
	}, [presentDeck, stage, swipe.ref]);

	useLayoutEffect(() => {
		if (active && artistId) reportPreview(artistId, true);
	}, [active, artistId]);

	useLayoutEffect(() => {
		if (active && stage === "pack")
			grip.current?.focus({ preventScroll: true });
	}, [active, stage]);

	useEffect(() => {
		if (!active || stage !== "cards" || !last || turned) return;
		if (prefersReducedMotion()) {
			setTurned(true);
			setRevealed(true);
			return;
		}
		const timer = window.setTimeout(
			() => setTurned(true),
			cards.length === 1 ? flipDelay + 140 : flipDelay,
		);
		return () => window.clearTimeout(timer);
	}, [active, cards.length, last, stage, turned]);

	useEffect(() => {
		if (!turned) return;
		if (prefersReducedMotion()) {
			setRevealed(true);
			return;
		}
		const timer = window.setTimeout(() => setRevealed(true), flipDuration / 2);
		return () => window.clearTimeout(timer);
	}, [turned]);

	useEffect(() => {
		if (stage !== "exit") return;
		if (!active) {
			finish();
			return;
		}
		const timeout = window.setTimeout(finish, exitDuration);
		return () => window.clearTimeout(timeout);
	}, [active, stage]);

	function advance() {
		if (!cards.length) onComplete();
		else if (stage === "count") {
			swipe.ref.current?.focus({ preventScroll: true });
			setStage("pack");
		} else if (stage === "cards") move(1);
	}
	function openPack() {
		swipe.ref.current?.focus({ preventScroll: true });
		setStage("cards");
	}

	return (
		<section
			{...swipe}
			aria-keyshortcuts={stage === "cards" ? "ArrowLeft ArrowRight" : undefined}
			aria-label="Top artists reveal"
			className="wrapped-story-frame wrapped-artist-reveal"
			data-active={active || undefined}
			data-stage={stage}
			onKeyDown={(event) => {
				if (stage === "cards") {
					swipe.onKeyDown(event);
					return;
				}
				if (
					!active ||
					event.defaultPrevented ||
					event.altKey ||
					event.ctrlKey ||
					event.metaKey
				)
					return;
				if (event.key === "ArrowRight") {
					event.preventDefault();
					if (stage === "pack") grip.current?.click();
					else advance();
				}
			}}
			style={
				{
					"--artist-exit-duration": `${exitDuration}ms`,
					"--artist-flip-duration": `${flipDuration}ms`,
				} as CSSProperties
			}
			tabIndex={stage === "cards" && compact ? 0 : -1}
		>
			<p
				aria-atomic="true"
				aria-live={active ? "polite" : "off"}
				className="sr-only"
			>
				{stage === "pack" && "Your top artists pack is ready to open."}
				{stage === "cards" && artist && (!last || revealed) && (
					<>
						Rank {cards.length - index},{" "}
						{wrappedNamesForMode(wrappedArtistNames(artist), titleMode).name}.
					</>
				)}
			</p>
			{(stage === "count" || stage === "pack") && (
				<div className="wrapped-artist-count" inert={stage !== "count"}>
					<h1>
						<span>You listened to</span>
						<strong>{whole.format(count)}</strong>
						<span>{count === 1 ? "artist" : "artists"}</span>
					</h1>
					<Button
						className="wrapped-story-playback"
						onClick={advance}
						size="lg"
						type="button"
					>
						See your top artists
						<ArrowRight aria-hidden="true" data-icon="inline-end" />
					</Button>
				</div>
			)}
			{(stage === "pack" || stage === "cards") && (
				<div className="wrapped-artist-pack-scene" inert={stage !== "pack"}>
					<h1 className="sr-only">Your top artists</h1>
					<WrappedArtistPack
						grip={grip}
						onOpen={openPack}
						sealed={stage === "pack"}
					/>
					<p className="wrapped-artist-pack-prompt">
						Pull the seal across the top
					</p>
				</div>
			)}
			{(stage === "cards" || stage === "exit") && (
				<div className="wrapped-artist-cards" inert={stage === "exit"}>
					<div
						className="wrapped-artist-deck"
						data-final={last && turned ? "turned" : undefined}
						ref={deck}
					>
						{cards.map((entry, order) => (
							<ArtistCard
								active={order === index}
								artist={entry}
								artworkColors={artworkColors}
								favorite={
									entry.favoriteId ? tracks.get(entry.favoriteId) : undefined
								}
								key={entry.id}
								order={order}
								rank={cards.length - order}
								revealed={revealed}
								titleMode={titleMode}
								turned={turned}
							/>
						))}
					</div>
					{compact ? (
						<div className="wrapped-artist-card-guide">
							{last && !revealed
								? "Revealing your top artist…"
								: last
									? "Swipe left to see rankings"
									: "Swipe left for the next card"}
							<span className="sr-only">
								Use the left and right arrow keys to browse.
							</span>
						</div>
					) : (
						<nav
							aria-label="Artist cards"
							className="wrapped-artist-card-actions"
						>
							<Button
								aria-label="Previous artist card"
								disabled={index === 0}
								onClick={() => move(-1)}
								size="icon-lg"
								type="button"
								variant="outline"
							>
								<ArrowLeft aria-hidden="true" />
							</Button>
							<Button
								className="wrapped-story-playback"
								disabled={last && !revealed}
								onClick={advance}
								size="lg"
								type="button"
							>
								{last ? "See the rankings" : "Next card"}
								<ArrowRight aria-hidden="true" data-icon="inline-end" />
							</Button>
						</nav>
					)}
				</div>
			)}
		</section>
	);
}
