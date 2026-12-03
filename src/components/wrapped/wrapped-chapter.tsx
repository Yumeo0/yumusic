import { Disc3, Play, SkipForward } from "lucide-react";
import { type CSSProperties, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { WrappedAudioState } from "@/lib/wrapped/preview-player";
import type { Count } from "@/lib/wrapped/recap";
import { type WrappedSnapshot, wrappedYear } from "@/lib/wrapped/saved";
import type { WrappedChapter, WrappedGenreStop } from "@/lib/wrapped/story";
import { decimal, percent, whole } from "./wrapped-chart";
import { WrappedCover } from "./wrapped-cover";
import { RangeLabel } from "./wrapped-report";
import "./wrapped-chapter.css";

function showsRecord({ id, art, meter }: WrappedChapter) {
	return (
		id === "songs" ||
		id === "repeat" ||
		id === "finale" ||
		(id === "rarity" && !!art && meter === undefined)
	);
}

function RecordArtwork({ cover }: { cover?: string }) {
	return (
		<div aria-hidden="true" className="wrapped-record-stage">
			<div className="wrapped-record">
				<div className="wrapped-record-label">
					<Disc3 className="size-1/2 opacity-55" strokeWidth={1} />
					{cover && (
						<WrappedCover
							className="wrapped-cover-image"
							key={cover}
							selected
							src={cover}
						/>
					)}
					<span className="wrapped-record-hole" />
				</div>
			</div>
		</div>
	);
}

function AlbumStack({ chapter }: { chapter: WrappedChapter }) {
	const sleeves = [
		{ id: chapter.id, label: chapter.headline, cover: chapter.art },
		...(chapter.ranking?.slice(0, 2) ?? []),
	];
	return (
		<div aria-hidden="true" className="wrapped-albums-stage">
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

type GenrePlayback = {
	activeGenre?: string;
	genreAudioStatus?: WrappedAudioState["status"];
	genreCueKey?: string;
	genreSongTitle?: string;
};

function GenreList({
	route: { stops, classified },
	activeGenre,
	genreAudioStatus,
	genreCueKey,
	genreSongTitle,
	playGenre,
	pauseStory,
	resumeStory,
}: {
	route: NonNullable<WrappedChapter["genreRoute"]>;
	playGenre: (stop: WrappedGenreStop) => void;
	pauseStory: () => void;
	resumeStory: () => void;
} & GenrePlayback) {
	const playable = stops.some(({ tracks }) => tracks.length > 0);
	const canSwitch = stops.some(({ tracks }) => tracks.length > 1);
	const song =
		genreAudioStatus === "unavailable"
			? "Song unavailable"
			: (genreSongTitle ??
				(genreAudioStatus === "loading" ? "Loading song…" : undefined));
	return (
		<div className="wrapped-chart wrapped-genre-list">
			<ol
				aria-label="Top genres by share of genre-tagged plays"
				className="wrapped-genre-rows"
				// biome-ignore lint/a11y/noRedundantRoles: Preserve list semantics in WebKit when CSS removes the markers.
				role="list"
			>
				{stops.map((stop) => {
					const active = activeGenre === stop.id;
					const share = percent(stop.count, classified);
					const plays = `${decimal.format(stop.count)} ${stop.count === 1 ? "play" : "plays"}`;
					const another = active && stop.tracks.length > 1;
					const action = !stop.tracks.length
						? "No matched songs"
						: another
							? "Play another song"
							: "Play a song";
					const detail = active ? song : undefined;
					const ActionIcon = another ? SkipForward : Play;
					return (
						<li key={stop.id}>
							<button
								aria-current={active || undefined}
								aria-label={`${stop.label}, ${share}, ${plays}. ${detail ? `${detail}. ` : ""}${action}`}
								className="wrapped-genre-row"
								disabled={!stop.tracks.length}
								onClick={() => playGenre(stop)}
								onFocus={(event) => {
									if (event.currentTarget.matches(":focus-visible"))
										pauseStory();
								}}
								title={action}
								type="button"
							>
								<span className="wrapped-genre-description">
									<span className="wrapped-genre-name">{stop.label}</span>
									{detail && (
										<span
											className="wrapped-genre-song"
											key={`${genreCueKey}:${detail}`}
											title={detail}
										>
											{detail}
										</span>
									)}
								</span>
								<span className="wrapped-genre-stats">
									<span className="wrapped-genre-share">{share}</span>
									<span className="wrapped-genre-plays">{plays}</span>
								</span>
								<span aria-hidden="true" className="wrapped-genre-action">
									{stop.tracks.length > 0 && (
										<ActionIcon key={active ? genreCueKey : undefined} />
									)}
								</span>
							</button>
						</li>
					);
				})}
			</ol>
			{(!playable || canSwitch || activeGenre) && (
				<div className="wrapped-genre-controls">
					{(!playable || canSwitch) && (
						<p>
							{playable
								? "Select a genre again to switch songs."
								: "No songs could be matched to these genres."}
						</p>
					)}
					{activeGenre && (
						<Button onClick={resumeStory} size="sm" variant="outline">
							Resume story
						</Button>
					)}
				</div>
			)}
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
	range,
	activeGenre,
	genreAudioStatus,
	genreCueKey,
	genreSongTitle,
	playGenre,
	pauseStory,
	resumeStory,
}: {
	chapter: WrappedChapter;
	range: WrappedSnapshot["range"];
	playGenre: (stop: WrappedGenreStop) => void;
	pauseStory: () => void;
	resumeStory: () => void;
} & GenrePlayback) {
	if (chapter.id === "opening") {
		const year = wrappedYear(range);
		return (
			<div className="sr-only">
				<h1>{chapter.headline}</h1>
				<p>{year ?? <RangeLabel range={range} />}</p>
				{chapter.caption && <p>{chapter.caption}</p>}
			</div>
		);
	}
	return (
		<div className="wrapped-story-frame">
			<div className="wrapped-stage-grid">
				<div
					className="wrapped-story-copy"
					data-long-title={chapter.headline.length > 36 || undefined}
					key={chapter.id}
				>
					{chapter.id !== "finale" && (
						<p className="text-sm font-semibold opacity-80">{chapter.label}</p>
					)}
					<h1 className="wrapped-story-headline">{chapter.headline}</h1>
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
				{chapter.id === "overview" && (
					<div aria-hidden="true" className="wrapped-overview-sleeve-slot" />
				)}
				{chapter.chart && (
					<Chart
						key={`${chapter.id}:chart`}
						rows={chapter.chart}
						type={chapter.id}
					/>
				)}
				{chapter.genreRoute && (
					<GenreList
						activeGenre={activeGenre}
						genreAudioStatus={genreAudioStatus}
						genreCueKey={genreCueKey}
						genreSongTitle={genreSongTitle}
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
				{showsRecord(chapter) && <RecordArtwork cover={chapter.art} />}
				{chapter.id === "albums" && chapter.ranking && (
					<AlbumStack chapter={chapter} />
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
