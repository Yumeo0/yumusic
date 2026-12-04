import { Disc3, UserRound } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils/utils";
import { showsRecord, wrappedTrackCover } from "@/lib/wrapped/artwork";
import {
	type WrappedArtworkColors,
	wrappedArtworkTheme,
	wrappedCoverColor,
} from "@/lib/wrapped/colors";
import { wrappedListeningLabel } from "@/lib/wrapped/display";
import { type WrappedSnapshot, wrappedYear } from "@/lib/wrapped/saved";
import type { WrappedChapter } from "@/lib/wrapped/story";
import { whole } from "./wrapped-chart";
import { WrappedCover } from "./wrapped-cover";
import { WrappedEras } from "./wrapped-eras";
import { type WrappedGenrePlayback, WrappedGenres } from "./wrapped-genres";
import { WrappedHabits } from "./wrapped-habits";
import { WrappedRarityScene, WrappedRaritySky } from "./wrapped-rarity-scene";
import { RangeLabel } from "./wrapped-report";
import "./wrapped-chapter.css";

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

function AlbumStack({
	artworkColors,
	chapter,
}: {
	artworkColors: WrappedArtworkColors;
	chapter: WrappedChapter;
}) {
	const favoriteCover = wrappedTrackCover(chapter.track);
	const sleeves = [
		{ id: chapter.id, label: chapter.headline, cover: chapter.art },
		...(chapter.ranking?.slice(0, 2) ?? []),
	];
	return (
		<div aria-hidden="true" className="wrapped-albums-stage">
			<div className="wrapped-albums-fan">
				{[...sleeves].reverse().map(({ id, label, cover }, index) => (
					<div
						{...wrappedArtworkTheme(
							wrappedCoverColor(
								artworkColors,
								cover,
								id === chapter.id ? favoriteCover : undefined,
							),
						)}
						className="wrapped-album-sleeve"
						data-rank={sleeves.length - index}
						key={id}
					>
						{cover && (
							<WrappedCover
								className="wrapped-cover-image"
								fallback={
									id === chapter.id &&
									favoriteCover &&
									favoriteCover !== cover ? (
										<WrappedCover
											className="wrapped-cover-image"
											selected
											src={favoriteCover}
										/>
									) : undefined
								}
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

function RankingArtwork({
	photo,
	cover,
	featured,
}: {
	photo: boolean;
	cover?: string;
	featured?: boolean;
}) {
	const Icon = photo ? UserRound : Disc3;
	const fallback = <Icon className="size-[44%]" strokeWidth={1.4} />;
	return (
		<span
			aria-hidden="true"
			className="wrapped-rank-image"
			data-featured={featured || undefined}
			data-portrait={photo || undefined}
		>
			{cover ? (
				<WrappedCover fallback={fallback} key={cover} src={cover} />
			) : (
				fallback
			)}
		</span>
	);
}

const MARQUEE_PIXELS_PER_SECOND = 42;

function BackgroundMarquee({
	text,
	full = false,
}: {
	text: string;
	full?: boolean;
}) {
	const root = useRef<HTMLDivElement>(null);
	const firstTile = useRef<HTMLDivElement>(null);
	const [copies, setCopies] = useState(1);
	const [rows, setRows] = useState(2);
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
			if (pitch <= 0) return;
			const count = Math.max(1, Math.ceil(marquee.clientWidth / pitch));
			setCopies(count);
			if (full && tile.offsetHeight)
				setRows(
					Math.max(2, Math.ceil(marquee.clientHeight / tile.offsetHeight) + 1),
				);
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
	}, [full]);

	return (
		<div className="wrapped-background-type" ref={root}>
			{Array.from({ length: rows }, (_, index) => (
				<div
					className="wrapped-type-track"
					data-outline={index % 2 !== 0 || undefined}
					// biome-ignore lint/suspicious/noArrayIndexKey: The marquee rows have fixed positions.
					key={index}
				>
					<div
						className="wrapped-type-tile"
						ref={index === 0 ? firstTile : undefined}
					>
						{phrases}
					</div>
					<div className="wrapped-type-tile">{phrases}</div>
				</div>
			))}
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
			{chapter.rarity && <WrappedRaritySky key={chapter.rarity.scene} />}
			{hasMarquee && (
				<BackgroundMarquee
					full={chapter.id === "finale"}
					key={chapter.id}
					text={chapter.headline}
				/>
			)}
		</div>
	);
}

export function ChapterStage({
	active,
	artworkColors,
	chapter,
	range,
	...genrePlayback
}: {
	active: boolean;
	artworkColors: WrappedArtworkColors;
	chapter: WrappedChapter;
	range: WrappedSnapshot["range"];
} & WrappedGenrePlayback) {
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
	if (chapter.listeningDay)
		return <WrappedHabits active={active} chapter={chapter} />;
	if (chapter.id === "eras")
		return <WrappedEras active={active} chapter={chapter} />;
	if (chapter.id === "genres")
		return (
			<WrappedGenres {...genrePlayback} active={active} chapter={chapter} />
		);
	const artistRanking = chapter.id === "artists";
	const showListeningTime = artistRanking || chapter.id === "albums";
	const rankingArtwork = artistRanking || chapter.id === "songs";
	return (
		<div className="wrapped-story-frame">
			<div className="wrapped-stage-grid">
				<div
					className="wrapped-story-copy"
					data-long-title={chapter.headline.length > 36 || undefined}
					key={chapter.id}
				>
					{chapter.id !== "overview" && (
						<p className="text-sm font-semibold opacity-80">{chapter.label}</p>
					)}
					{artistRanking && (
						<RankingArtwork cover={chapter.art} featured photo />
					)}
					<h1 className="wrapped-story-headline">{chapter.headline}</h1>
					{chapter.alternateName && (
						<p className="wrap-break-word text-sm font-medium opacity-80 sm:text-base">
							{chapter.alternateName}
						</p>
					)}
					{chapter.rarity && (
						<p className="wrapped-rarity-event">{chapter.rarity.event}</p>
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
				{chapter.id === "overview" && (
					<div aria-hidden="true" className="wrapped-overview-sleeve-slot" />
				)}
				{chapter.rarity && <WrappedRarityScene scene={chapter.rarity.scene} />}
				{showsRecord(chapter) && <RecordArtwork cover={chapter.art} />}
				{chapter.id === "albums" && chapter.ranking && (
					<AlbumStack artworkColors={artworkColors} chapter={chapter} />
				)}
				{!!chapter.ranking?.length && (
					<ol
						className="wrapped-story-ranking"
						key={`${chapter.id}:ranking`}
						start={2}
					>
						{chapter.ranking.map(
							(
								{
									id,
									label,
									alternateName,
									note,
									count,
									cover,
									listeningSeconds,
								},
								index,
							) => (
								<li
									className="wrapped-story-ranking-row"
									data-artwork={rankingArtwork || undefined}
									key={id}
								>
									<span aria-hidden="true" className="wrapped-rank-index">
										{index + 2}
									</span>
									{rankingArtwork && (
										<RankingArtwork cover={cover} photo={artistRanking} />
									)}
									<span className="min-w-0 wrap-break-word font-semibold">
										{label}
										{alternateName && (
											<span className="block text-xs font-medium opacity-80">
												{alternateName}
											</span>
										)}
										{note && (
											<span className="block text-xs font-normal opacity-75">
												{note}
											</span>
										)}
									</span>
									<span
										className={cn(
											"self-baseline text-right text-xs tabular-nums",
											showListeningTime ? "max-w-28" : "whitespace-nowrap",
										)}
									>
										{showListeningTime
											? wrappedListeningLabel({ listeningSeconds })
											: `${whole.format(count)} ${count === 1 ? "play" : "plays"}`}
									</span>
								</li>
							),
						)}
					</ol>
				)}
			</div>
		</div>
	);
}
