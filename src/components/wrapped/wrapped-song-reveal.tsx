import { ArrowRight, Disc3 } from "lucide-react";
import {
	type CSSProperties,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { prefersReducedMotion } from "@/lib/motion/spring";
import type { TitleMode } from "@/lib/utils/title";
import { wrappedTrackCover } from "@/lib/wrapped/artwork";
import {
	wrappedCreditFormatter,
	wrappedNamesForMode,
	wrappedTrackNames,
} from "@/lib/wrapped/display";
import type { WrappedRecap } from "@/lib/wrapped/recap";
import { wrappedRevealLimits } from "@/lib/wrapped/story";
import { WRAPPED_SWIPE_AXIS_THRESHOLD } from "./use-wrapped-chapter-scroll";
import { whole } from "./wrapped-chart";
import { WrappedCover } from "./wrapped-cover";
import "./wrapped-song-reveal.css";

type Point = readonly [number, number];
type Sweep = readonly [Point, Point, Point];
const destinations = [
	[0.36, 0.72],
	[0.69, 0.35],
	[0.5, 0.52],
] as const;
const sweeps = [
	[
		[-0.2, 0.2],
		[0.86, -0.07],
		[1.06, 0.83],
	],
	[
		[1.17, 0.27],
		[0.25, -0.03],
		[-0.12, 0.9],
	],
	[
		[0.28, 1.18],
		[-0.24, 0.24],
		[0.93, -0.08],
	],
] as const;
const introDuration = 3_200;
const sweepDuration = 1_120;
const exitDuration = 250;
const maxGridCovers = 25;
const coverFallback = (
	<Disc3
		aria-hidden="true"
		className="wrapped-song-focus-icon"
		strokeWidth={0.75}
	/>
);

function sweepPoint([start, bend, approach]: Sweep, end: Point, t: number) {
	const rest = 1 - t;
	const a = rest ** 3;
	const b = 3 * rest ** 2 * t;
	const c = 3 * rest * t ** 2;
	const d = t ** 3;
	return [
		a * start[0] + b * bend[0] + c * approach[0] + d * end[0],
		a * start[1] + b * bend[1] + c * approach[1] + d * end[1],
	];
}

export function WrappedSongReveal({
	active,
	recap,
	titleMode,
	onComplete,
	onPreviewChange,
}: {
	active: boolean;
	recap: WrappedRecap;
	titleMode: TitleMode;
	onComplete: () => void;
	onPreviewChange: (id: string, playing: boolean) => void;
}) {
	const ranked = useMemo(
		() => recap.songs.slice(0, wrappedRevealLimits.songs).reverse(),
		[recap.songs],
	);
	const covers = useMemo(() => {
		const rest = recap.songs.slice(ranked.length, maxGridCovers);
		return [...new Set([...rest, ...ranked].map(wrappedTrackCover))].filter(
			(cover) => cover !== undefined,
		);
	}, [ranked, recap.songs]);
	const artistCredit = useMemo(
		() => wrappedCreditFormatter(recap.artists, titleMode),
		[recap.artists, titleMode],
	);
	const [size, setSize] = useState({ width: 0, height: 0 });
	const [intro, setIntro] = useState(true);
	const [index, setIndex] = useState(0);
	const [detail, setDetail] = useState<number>();
	const [leaving, setLeaving] = useState(false);
	const grid = useRef<HTMLDivElement>(null);
	const target = useRef<HTMLDivElement>(null);
	const sleeve = useRef<HTMLDivElement>(null);
	const advance = useRef<HTMLButtonElement>(null);
	const origin = useRef<DOMRect>(undefined);
	const pointer = useRef<{
		id: number;
		x: number;
		y: number;
		axis?: "horizontal" | "vertical";
	}>(null);
	const sweepStart = useRef({ index: -1, time: 0 });
	const reportPreview = useEffectEvent(onPreviewChange);
	const finish = useEffectEvent(onComplete);
	const song = ranked[index];
	const songId = song?.id;
	const showingDetail = detail === index;
	const width = size.width;
	const height = size.height;
	const columns = Math.min(16, Math.max(5, Math.round(width / 90)));
	const rows = width
		? Math.min(13, Math.max(3, Math.round((height * columns) / width)))
		: 7;
	const tileSize = Math.max(0, Math.min(width / columns, height / rows) - 5);
	const seats = destinations.map(
		([x, y]) => Math.floor(y * rows) * columns + Math.floor(x * columns),
	);
	const seat = seats[index];

	useLayoutEffect(() => {
		const field = grid.current;
		if (!field) return;
		const measure = () => {
			const { clientWidth: width, clientHeight: height } = field;
			setSize((current) =>
				current.width === width && current.height === height
					? current
					: { width, height },
			);
		};
		const observer = new ResizeObserver(measure);
		observer.observe(field);
		measure();
		return () => observer.disconnect();
	}, []);

	useLayoutEffect(() => {
		if (!active || !songId) return;
		reportPreview(songId, true);
		const button = advance.current;
		if (
			button &&
			button.ownerDocument.activeElement ===
				button.closest(".wrapped-story-viewport")
		)
			button.focus({ preventScroll: true });
	}, [active, songId]);

	useEffect(() => {
		if (!active || !intro) return;
		const timer = window.setTimeout(() => setIntro(false), introDuration);
		return () => window.clearTimeout(timer);
	}, [active, intro]);

	useLayoutEffect(() => {
		const field = grid.current;
		if (!active || intro || showingDetail || !field || !width || !height)
			return;
		if (prefersReducedMotion()) {
			setDetail(index);
			return;
		}
		if (sweepStart.current.index !== index)
			sweepStart.current = { index, time: performance.now() };
		const start = sweepStart.current.time;
		const cellWidth = width / columns;
		const cellHeight = height / rows;
		const radiusSquared = (Math.min(cellWidth, cellHeight) * 2.45) ** 2;
		const end: Point = [
			((seat % columns) + 0.5) / columns,
			(Math.floor(seat / columns) + 0.5) / rows,
		];
		const tiles = Array.from(
			field.querySelectorAll<HTMLElement>(".wrapped-song-cover-tile"),
			(node, cell) => ({
				node,
				x: ((cell % columns) + 0.5) * cellWidth,
				y: (Math.floor(cell / columns) + 0.5) * cellHeight,
				lift: -1,
			}),
		);
		let frame = 0;
		const paint = (now: number) => {
			// Ease the whole curve so the point carries its speed through the sweep.
			const progress = Math.min(1, (now - start) / sweepDuration);
			const [x, y] = sweepPoint(
				sweeps[index],
				end,
				(1 - Math.cos(progress * Math.PI)) / 2,
			);
			for (const tile of tiles) {
				const distance = (tile.x - x * width) ** 2 + (tile.y - y * height) ** 2;
				const lift =
					Math.round(Math.max(0, 1 - distance / radiusSquared) ** 2 * 1_000) /
					1_000;
				if (tile.lift === lift) continue;
				tile.lift = lift;
				tile.node.style.transform = `scale(${0.35 + lift * 0.65})`;
				tile.node.style.opacity = String(0.5 + lift * 0.5);
			}
			if (progress < 1) frame = requestAnimationFrame(paint);
			else {
				origin.current = target.current?.getBoundingClientRect();
				setDetail(index);
			}
		};
		paint(performance.now());
		return () => cancelAnimationFrame(frame);
	}, [active, columns, height, index, intro, rows, seat, showingDetail, width]);

	useLayoutEffect(() => {
		const image = sleeve.current;
		const from = origin.current;
		if (!showingDetail || !image || !from) return;
		origin.current = undefined;
		const to = image.getBoundingClientRect();
		if (!from.width || !to.width || prefersReducedMotion()) return;
		const x = from.left + from.width / 2 - to.left - to.width / 2;
		const y = from.top + from.height / 2 - to.top - to.height / 2;
		const animation = image.animate(
			[
				{
					transform: `translate(${x}px, ${y}px) scale(${from.width / to.width})`,
				},
				{ transform: "none" },
			],
			{ duration: 510, easing: "cubic-bezier(0.2, 0.74, 0.25, 1)" },
		);
		return () => animation.cancel();
	}, [showingDetail]);

	useEffect(() => {
		if (!leaving) return;
		if (!active) {
			finish();
			return;
		}
		const timer = window.setTimeout(finish, exitDuration);
		return () => window.clearTimeout(timer);
	}, [active, leaving]);

	if (!song) return null;
	const detailSong = detail === undefined ? undefined : ranked[detail];
	const names =
		detailSong && wrappedNamesForMode(wrappedTrackNames(detailSong), titleMode);
	const detailCover = wrappedTrackCover(detailSong);
	const last = index === ranked.length - 1;
	const action = intro
		? "See your top songs"
		: !showingDetail
			? "Reveal song"
			: last
				? "See song rankings"
				: "Next song";

	function advanceSong() {
		if (!active || leaving) return;
		if (intro) {
			setIntro(false);
			return;
		}
		if (!showingDetail) {
			origin.current = target.current?.getBoundingClientRect();
			setDetail(index);
		} else if (!last) setIndex(index + 1);
		else if (prefersReducedMotion()) onComplete();
		else setLeaving(true);
	}

	return (
		<section
			aria-label="Top songs reveal"
			className="wrapped-song-reveal"
			data-detail={showingDetail || undefined}
			data-exit={leaving || undefined}
			data-intro={intro || undefined}
			style={
				{
					"--song-columns": columns,
					"--song-rows": rows,
					"--song-tile-size": `${tileSize}px`,
					"--song-exit-duration": `${exitDuration}ms`,
				} as CSSProperties
			}
		>
			<p aria-live={active ? "polite" : "off"} className="sr-only">
				{showingDetail &&
					names &&
					`Number ${ranked.length - index}, ${names.name}`}
			</p>
			<div aria-hidden={!intro} className="wrapped-song-intro">
				<h1 className="wrapped-story-headline">
					Let’s start by looking at your favorite songs this year.
				</h1>
			</div>
			<div aria-hidden="true" className="wrapped-song-cover-grid" ref={grid}>
				{Array.from({ length: columns * rows }, (_, cell) => {
					const featured = seats.indexOf(cell);
					const source = ranked[featured]
						? wrappedTrackCover(ranked[featured])
						: covers[cell % covers.length];
					return (
						// biome-ignore lint/suspicious/noArrayIndexKey: The grid cells have fixed positions.
						<div className="wrapped-song-cover-cell" key={cell}>
							<div
								className="wrapped-song-cover-tile"
								data-target={cell === seat || undefined}
								ref={cell === seat ? target : undefined}
							>
								{source ? (
									<WrappedCover
										fallback={coverFallback}
										highResolution={false}
										src={source}
									/>
								) : (
									coverFallback
								)}
							</div>
						</div>
					);
				})}
			</div>
			{detailSong && names && detail !== undefined && (
				<div
					aria-hidden={!showingDetail}
					className="wrapped-song-focus"
					data-visible={showingDetail || undefined}
					key={detail}
				>
					<div
						aria-hidden="true"
						className="wrapped-song-focus-cover"
						ref={sleeve}
					>
						{detailCover ? (
							<WrappedCover fallback={coverFallback} src={detailCover} />
						) : (
							coverFallback
						)}
					</div>
					<div className="wrapped-song-focus-info">
						<p className="wrapped-song-focus-rank">
							#{ranked.length - detail} song
						</p>
						<h1 className="wrapped-story-headline" title={names.name}>
							{names.name}
						</h1>
						{names.alternate && (
							<p className="wrapped-song-focus-alternate">{names.alternate}</p>
						)}
						{detailSong.credit && (
							<p className="wrapped-song-focus-credit">
								{artistCredit(detailSong.credit)}
							</p>
						)}
						<p className="wrapped-song-focus-plays">
							{whole.format(detailSong.count)}{" "}
							{detailSong.count === 1 ? "play" : "plays"}
						</p>
					</div>
				</div>
			)}
			<button
				aria-disabled={leaving || undefined}
				aria-label={action}
				className="wrapped-song-advance"
				data-ranking-reveal=""
				onClick={(event) => {
					const start = pointer.current;
					pointer.current = null;
					if (
						event.detail !== 0 &&
						start &&
						(start.axis ||
							Math.hypot(event.clientX - start.x, event.clientY - start.y) > 10)
					)
						return;
					advanceSong();
				}}
				onPointerCancel={() => {
					pointer.current = null;
				}}
				onPointerDown={(event) => {
					if (event.isPrimary && event.button === 0)
						pointer.current = {
							id: event.pointerId,
							x: event.clientX,
							y: event.clientY,
						};
				}}
				onPointerMove={(event) => {
					const start = pointer.current;
					if (!start || start.id !== event.pointerId || start.axis) return;
					const x = Math.abs(event.clientX - start.x);
					const y = Math.abs(event.clientY - start.y);
					if (Math.max(x, y) < WRAPPED_SWIPE_AXIS_THRESHOLD) return;
					start.axis = x > y ? "horizontal" : "vertical";
					if (start.axis === "horizontal")
						event.currentTarget.setPointerCapture(event.pointerId);
				}}
				onPointerUp={(event) => {
					const start = pointer.current;
					if (
						!start ||
						start.id !== event.pointerId ||
						start.axis === "vertical"
					)
						return;
					const distance = start.x - event.clientX;
					if (distance >= 38 && distance > Math.abs(event.clientY - start.y)) {
						start.axis = "horizontal";
						advanceSong();
					}
				}}
				ref={advance}
				type="button"
			>
				<span className="wrapped-song-advance-label">
					{action}
					<ArrowRight aria-hidden="true" />
				</span>
			</button>
		</section>
	);
}
