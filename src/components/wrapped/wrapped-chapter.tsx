import { Disc3, Play, SkipForward } from "lucide-react";
import {
	type CSSProperties,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Button } from "@/components/ui/button";
import type { Count } from "@/lib/wrapped/recap";
import type { WrappedSnapshot } from "@/lib/wrapped/saved";
import type { WrappedChapter, WrappedGenreStop } from "@/lib/wrapped/story";
import { percent, whole } from "./wrapped-chart";
import { WrappedCover } from "./wrapped-cover";
import { RangeLabel } from "./wrapped-report";
import "./wrapped-chapter.css";

function showsRecord({ id, art, meter }: WrappedChapter) {
	return (
		id === "opening" ||
		id === "songs" ||
		id === "repeat" ||
		id === "finale" ||
		(id === "rarity" && !!art && meter === undefined)
	);
}

function RecordArtwork({
	cover,
	covers,
	hidden,
}: {
	cover?: string;
	covers: string[];
	hidden: boolean;
}) {
	return (
		<div aria-hidden="true" className="wrapped-record-stage" hidden={hidden}>
			<div className="wrapped-record">
				<div className="wrapped-record-label">
					<Disc3 className="size-1/2 opacity-55" strokeWidth={1} />
					{covers.map((src) => (
						<WrappedCover
							className="wrapped-cover-image"
							key={src}
							selected={cover === src}
							src={src}
						/>
					))}
					<span className="wrapped-record-hole" />
				</div>
			</div>
		</div>
	);
}

function AlbumStack({
	chapter,
	active,
}: {
	chapter: WrappedChapter;
	active: boolean;
}) {
	const sleeves = [
		{ id: chapter.id, label: chapter.headline, cover: chapter.art },
		...(chapter.ranking?.slice(0, 2) ?? []),
	];
	return (
		<div
			aria-hidden="true"
			className="wrapped-albums-stage"
			data-active={active}
			hidden={!active}
		>
			<div className="wrapped-albums-fan">
				{[...sleeves].reverse().map(({ id, label, cover }, index) => (
					<div
						className="wrapped-album-sleeve"
						data-rank={sleeves.length - index}
						key={id}
					>
						{cover && (
							<WrappedCover
								className="wrapped-cover-image"
								key={cover}
								selected
								src={cover}
							/>
						)}
						<span className="wrapped-sleeve-title">{label}</span>
					</div>
				))}
			</div>
		</div>
	);
}

function Chart({ rows, type }: { rows: Count[]; type: WrappedChapter["id"] }) {
	const high = Math.max(1, ...rows.map(({ count }) => count));
	if (type === "habits")
		return (
			<div className="wrapped-chart wrapped-hour-chart">
				<ol aria-label="Plays by hour" className="wrapped-hour-bars">
					{rows.map(({ label, count }, index) => (
						<li
							data-peak={count === high}
							key={label}
							style={
								{
									"--level": `${(count / high) * 100}%`,
									"--row": index,
								} as CSSProperties
							}
							title={`${label} · ${whole.format(count)} plays`}
						>
							<span className="sr-only">
								{label}, {whole.format(count)} plays
							</span>
							<span aria-hidden="true" className="wrapped-hour-level" />
						</li>
					))}
				</ol>
				<div aria-hidden="true" className="wrapped-hour-scale">
					<span>00:00</span>
					<span>12:00</span>
					<span>23:00</span>
				</div>
			</div>
		);
	if (type === "eras") {
		const decades = [...rows].sort((a, b) => a.label.localeCompare(b.label));
		return (
			<ol
				aria-label="Plays by decade"
				className="wrapped-chart wrapped-era-stops"
			>
				{decades.map(({ label, count }, index) => (
					<li
						key={label}
						style={
							{
								"--level": `${(count / high) * 100}%`,
								"--row": index,
							} as CSSProperties
						}
					>
						<span className="wrapped-era-count">
							{whole.format(count)} <span className="sr-only">plays</span>
						</span>
						<span aria-hidden="true" className="wrapped-era-level" />
						<span className="wrapped-era-name">{label}</span>
					</li>
				))}
			</ol>
		);
	}
	return null;
}

function GenreRoute({
	route: { stops, classified },
	activeGenre,
	playGenre,
	pauseStory,
	resumeStory,
}: {
	route: NonNullable<WrappedChapter["genreRoute"]>;
	activeGenre?: string;
	playGenre: (stop: WrappedGenreStop) => void;
	pauseStory: () => void;
	resumeStory: () => void;
}) {
	const playable = stops.some(({ tracks }) => tracks.length > 0);
	const canSwitch = stops.some(({ tracks }) => tracks.length > 1);
	return (
		<div className="wrapped-chart wrapped-genre-route">
			<div className="wrapped-genre-map">
				<ol
					aria-label="Top genres by share of genre-tagged plays"
					className="wrapped-genre-stops"
				>
					{stops.map((stop) => {
						const active = activeGenre === stop.id;
						const share = percent(stop.count, classified);
						const another = active && stop.tracks.length > 1;
						const action = !stop.tracks.length
							? "No matched songs"
							: another
								? "Play another song"
								: "Play a song";
						return (
							<li key={stop.id}>
								<button
									aria-current={active || undefined}
									aria-label={`${stop.label}, ${share}. ${action}`}
									className="wrapped-genre-stop"
									disabled={!stop.tracks.length}
									onClick={() => playGenre(stop)}
									onFocus={(event) => {
										if (event.currentTarget.matches(":focus-visible"))
											pauseStory();
									}}
									title={`${stop.label} · ${action}`}
									type="button"
								>
									<span className="wrapped-genre-name">{stop.label}</span>
									<span aria-hidden="true" className="wrapped-genre-node">
										{active && (another ? <SkipForward /> : <Play />)}
									</span>
									<span className="wrapped-genre-share">{share}</span>
								</button>
							</li>
						);
					})}
				</ol>
			</div>
			<div className="wrapped-genre-controls">
				<p>
					{playable
						? "Choose a stop to play a song."
						: "No songs could be matched to these stops."}
					{canSwitch && " Choose it again to switch tracks."}
				</p>
				{activeGenre && (
					<Button onClick={resumeStory} size="sm" variant="outline">
						Resume story
					</Button>
				)}
			</div>
		</div>
	);
}

const MARQUEE_PIXELS_PER_SECOND = 52;

function BackgroundMarquee({ text }: { text: string }) {
	const root = useRef<HTMLDivElement>(null);
	const firstTile = useRef<HTMLDivElement>(null);
	const [copies, setCopies] = useState(1);
	const phrases = Array.from({ length: copies }, (_, index) => (
		// biome-ignore lint/suspicious/noArrayIndexKey: These are identical copies at fixed positions.
		<span key={index}>{text}</span>
	));

	useLayoutEffect(() => {
		const marquee = root.current;
		const tile = firstTile.current;
		const phrase = tile?.firstElementChild;
		if (!marquee || !tile || !(phrase instanceof HTMLElement)) return;
		const fitTile = () => {
			const pitch =
				phrase.offsetWidth +
				Number.parseFloat(getComputedStyle(tile).columnGap);
			const count = Math.max(1, Math.ceil(marquee.clientWidth / pitch));
			setCopies(count);
			marquee.style.setProperty(
				"--type-duration",
				`${(count * pitch) / MARQUEE_PIXELS_PER_SECOND}s`,
			);
		};
		fitTile();
		const observer = new ResizeObserver(fitTile);
		observer.observe(marquee);
		observer.observe(phrase);
		return () => observer.disconnect();
	}, []);

	return (
		<div className="wrapped-background-type" ref={root}>
			<div className="wrapped-type-track">
				<div className="wrapped-type-tile" ref={firstTile}>
					{phrases}
				</div>
				<div className="wrapped-type-tile">{phrases}</div>
			</div>
			<div className="wrapped-type-track" data-outline>
				<div className="wrapped-type-tile">{phrases}</div>
				<div className="wrapped-type-tile">{phrases}</div>
			</div>
		</div>
	);
}

export function ChapterBackdrop({ chapter }: { chapter: WrappedChapter }) {
	const hasMarquee =
		chapter.id === "artists" ||
		chapter.id === "repeat" ||
		chapter.id === "finale";
	return (
		<div aria-hidden="true" className="wrapped-chapter-backdrop">
			{hasMarquee && (
				<BackgroundMarquee key={chapter.id} text={chapter.headline} />
			)}
		</div>
	);
}

export function ChapterStage({
	chapter,
	chapters,
	range,
	activeGenre,
	playGenre,
	pauseStory,
	resumeStory,
}: {
	chapter: WrappedChapter;
	chapters: WrappedChapter[];
	range: WrappedSnapshot["range"];
	activeGenre?: string;
	playGenre: (stop: WrappedGenreStop) => void;
	pauseStory: () => void;
	resumeStory: () => void;
}) {
	const covers = useMemo(
		() => [
			...new Set(
				chapters.flatMap((item) =>
					item.art && showsRecord(item) ? [item.art] : [],
				),
			),
		],
		[chapters],
	);
	const albums = chapters.find(({ id, ranking }) => id === "albums" && ranking);
	const opening = chapter.id === "opening";
	return (
		<div className="wrapped-story-frame">
			<div className="wrapped-stage-grid">
				<div
					className="wrapped-story-copy"
					data-long-title={chapter.headline.length > 36 || undefined}
					key={chapter.id}
				>
					{!opening && chapter.id !== "finale" && (
						<p className="text-sm font-semibold opacity-80">{chapter.label}</p>
					)}
					<h1 className="wrapped-story-headline">{chapter.headline}</h1>
					{opening && (
						<p className="text-sm font-medium opacity-85">
							<RangeLabel range={range} />
						</p>
					)}
					{chapter.caption && (
						<p className="wrapped-story-caption">{chapter.caption}</p>
					)}
					{chapter.metrics && (
						<dl className="wrapped-story-metrics">
							{chapter.metrics.map(({ label, value }) => (
								<div className="min-w-0" key={label}>
									<dt>{label}</dt>
									<dd>{value}</dd>
								</div>
							))}
						</dl>
					)}
				</div>
				{chapter.chart && (
					<Chart
						key={`${chapter.id}:chart`}
						rows={chapter.chart}
						type={chapter.id}
					/>
				)}
				{chapter.genreRoute && (
					<GenreRoute
						activeGenre={activeGenre}
						pauseStory={pauseStory}
						playGenre={playGenre}
						resumeStory={resumeStory}
						route={chapter.genreRoute}
					/>
				)}
				{chapter.meter !== undefined && (
					<div
						aria-hidden="true"
						className="wrapped-rarity-dial"
						style={{ "--level": `${chapter.meter * 100}%` } as CSSProperties}
					/>
				)}
				<RecordArtwork
					cover={chapter.art}
					covers={covers}
					hidden={!showsRecord(chapter)}
				/>
				{albums && (
					<AlbumStack active={chapter.id === "albums"} chapter={albums} />
				)}
				{!!chapter.ranking?.length && (
					<ol
						className="wrapped-story-ranking"
						key={`${chapter.id}:ranking`}
						start={2}
					>
						{chapter.ranking.map(({ id, label, note, count }, index) => (
							<li className="wrapped-story-ranking-row" key={id}>
								<span aria-hidden="true" className="wrapped-rank-index">
									{index + 2}
								</span>
								<span className="min-w-0 wrap-break-word font-semibold">
									{label}
									{note && (
										<span className="block text-xs font-normal opacity-75">
											{note}
										</span>
									)}
								</span>
								<span className="self-baseline whitespace-nowrap text-xs tabular-nums">
									{whole.format(count)} {count === 1 ? "play" : "plays"}
								</span>
							</li>
						))}
					</ol>
				)}
			</div>
		</div>
	);
}
