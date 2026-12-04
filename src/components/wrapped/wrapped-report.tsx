import { Disc3 } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { useSettings } from "@/lib/stores/settings";
import type { TitleMode } from "@/lib/utils/title";
import { cn } from "@/lib/utils/utils";
import {
	wrappedArtistLabel,
	wrappedCreditFormatter,
	wrappedListeningLabel,
	wrappedRecapWithSoundtrackNames,
	wrappedTitleLabel,
	wrappedTrackLabel,
} from "@/lib/wrapped/display";
import type { SavedWrappedCue } from "@/lib/wrapped/highlights";
import {
	RARE_LISTENER_LIMIT,
	type WrappedInsights,
} from "@/lib/wrapped/insights";
import type { WrappedRange } from "@/lib/wrapped/range";
import { fillWrappedArtistProfiles } from "@/lib/wrapped/ranking-artwork";
import { wrappedRarity } from "@/lib/wrapped/rarity";
import type { RankedEntity, Track, WrappedRecap } from "@/lib/wrapped/recap";
import { WRAPPED_SECTIONS, type WrappedSection } from "@/lib/wrapped/sections";
import {
	Chart,
	decimal,
	formatDay,
	formatPeriod,
	percent,
	whole,
} from "./wrapped-chart";
import { WrappedCover } from "./wrapped-cover";

export function RangeLabel({ range }: { range: WrappedRange }) {
	return (
		<>
			{range.from
				? `${formatDay(range.from)} to ${formatDay(range.through)}`
				: `All time through ${formatDay(range.through)}`}{" "}
			<span className="whitespace-nowrap">({range.timezone})</span>
		</>
	);
}

function Artwork({
	cover,
	className,
	highResolution = false,
}: {
	cover?: string;
	className?: string;
	highResolution?: boolean;
}) {
	const fallback = (
		<Disc3
			aria-hidden="true"
			className="size-1/2 opacity-70"
			strokeWidth={1.4}
		/>
	);
	return (
		<div
			className={cn(
				"grid aspect-square shrink-0 place-items-center overflow-hidden bg-muted text-muted-foreground",
				className,
			)}
		>
			{cover ? (
				<WrappedCover
					className="size-full object-cover"
					fallback={fallback}
					highResolution={highResolution}
					loading="lazy"
					src={cover}
				/>
			) : (
				fallback
			)}
		</div>
	);
}

function Ranking<
	T extends { id: string; label: string; count: number; cover?: string },
>({
	rows,
	detail,
	title = (row) => row.label,
	statistic = (row) =>
		`${whole.format(row.count)} ${row.count === 1 ? "play" : "plays"}`,
}: {
	rows: T[];
	detail: (row: T) => ReactNode;
	title?: (row: T) => string;
	statistic?: (row: T) => string;
}) {
	const [limit, setLimit] = useState(10);
	if (!rows.length)
		return (
			<Note>
				There are no entries with enough information to rank in this period.
			</Note>
		);
	return (
		<>
			<ol className="divide-y divide-border">
				{rows.slice(0, limit).map((row, index) => (
					<li className="flex items-start gap-3 py-3" key={row.id}>
						<span
							aria-hidden="true"
							className="w-6 shrink-0 pt-0.5 text-right text-xs text-muted-foreground tabular-nums"
						>
							{index + 1}
						</span>
						{row.cover && (
							<Artwork
								className="w-10 rounded-md"
								cover={row.cover}
								key={row.cover}
							/>
						)}
						<div className="min-w-0 flex-1">
							<p className="wrap-break-word text-sm font-semibold">
								{title(row)}
							</p>
							<div className="text-xs text-muted-foreground">{detail(row)}</div>
						</div>
						<span className="max-w-[40%] shrink-0 text-right text-sm tabular-nums">
							{statistic(row)}
						</span>
					</li>
				))}
			</ol>
			{rows.length > limit && (
				<Button
					className="mt-2"
					onClick={() => setLimit((value) => value + 40)}
					size="sm"
					variant="outline"
				>
					Show more ({whole.format(rows.length - limit)} remaining)
				</Button>
			)}
		</>
	);
}

function Note({ children }: { children: ReactNode }) {
	return <p className="text-sm text-muted-foreground">{children}</p>;
}

function Facts({ facts }: { facts: [string, ReactNode][] }) {
	return (
		<dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
			{facts.map(([label, value]) => (
				<div className="min-w-0 border-l border-border pl-3" key={label}>
					<dt className="text-xs text-muted-foreground">{label}</dt>
					<dd className="mt-1 wrap-break-word font-medium tabular-nums">
						{value}
					</dd>
				</div>
			))}
		</dl>
	);
}

function trackDates(track: Track, timeZone: string) {
	const first = new Date(track.first * 1_000).toLocaleDateString(undefined, {
		dateStyle: "medium",
		timeZone,
	});
	const last = new Date(track.last * 1_000).toLocaleDateString(undefined, {
		dateStyle: "medium",
		timeZone,
	});
	return first === last
		? `Played ${first}`
		: `First played ${first} · Last played ${last}`;
}

function creditDetails(
	row: RankedEntity,
	tracks: Track[],
	titleMode: TitleMode,
	artistCredit: (label: string) => string,
) {
	const favorite =
		row.favoriteId && tracks.find(({ id }) => id === row.favoriteId);
	const title = favorite
		? wrappedTrackLabel(favorite, titleMode)
		: row.favorite && wrappedTitleLabel(row.favorite, titleMode);
	const credit = row.credit && artistCredit(row.credit);
	return `${credit ? `${credit} · ` : ""}${whole.format(row.tracks)} ${row.tracks === 1 ? "song" : "songs"}${title ? ` · Top track ${title}` : ""}`;
}

function Highlights({
	section,
	recap,
	insights,
	titleMode,
}: {
	section: WrappedSection;
	recap: WrappedRecap;
	insights: WrappedInsights;
	titleMode: TitleMode;
}): { title: string; subtitle: string; cover?: string } | undefined {
	if (section === "songs" && recap.songs[0]) {
		const song = recap.songs[0];
		const artistCredit = wrappedCreditFormatter(recap.artists, titleMode);
		return {
			title: wrappedTrackLabel(song, titleMode),
			subtitle: `${song.credit ? `${artistCredit(song.credit)} · ` : ""}${whole.format(song.count)} plays of your top song`,
			cover: song.cover,
		};
	}
	if (section === "albums" && recap.albums[0])
		return {
			title: wrappedTitleLabel(
				recap.albums[0].label,
				titleMode,
				recap.albums[0].alternateName,
			),
			subtitle: wrappedListeningLabel(recap.albums[0]),
			cover: recap.albums[0].cover,
		};
	if (section === "artists" && recap.artists[0])
		return {
			title: wrappedArtistLabel(recap.artists[0], titleMode),
			subtitle: wrappedListeningLabel(recap.artists[0]),
			cover: recap.artists[0].cover,
		};
	if (section === "overview" && recap.total)
		return {
			title: `${whole.format(recap.total)} plays`,
			subtitle: `Over ${whole.format(recap.activeDays)} listening ${recap.activeDays === 1 ? "day" : "days"}`,
		};
	if (section === "genres" && insights.genres?.genres[0])
		return {
			title: insights.genres.genres[0].label,
			subtitle: "Your most listened genre",
		};
	if (section === "rarity" && insights.rarity) {
		const { share, rare, covered } = insights.rarity;
		const rating = wrappedRarity(share);
		if (rating)
			return {
				title: rating.title,
				subtitle: `${percent(rare, covered)} of eligible plays went to songs with fewer than ${whole.format(RARE_LISTENER_LIMIT)} listeners`,
			};
	}
	if (section === "habits" && recap.streak)
		return {
			title: `${whole.format(recap.streak.length)} ${recap.streak.length === 1 ? "day" : "days"}`,
			subtitle: "Your longest listening streak",
		};
	if (section === "repeat" && recap.replay)
		return {
			title: wrappedTrackLabel(recap.replay.track, titleMode),
			subtitle: `Played ${whole.format(recap.replay.count)} times on ${formatDay(recap.replay.day)}`,
			cover: recap.replay.track.cover,
		};
	if (section === "eras" && insights.eras?.decades[0])
		return {
			title: `The ${insights.eras.decades[0].label}`,
			subtitle: "Your most listened release decade",
		};
}

function Habits({ recap }: { recap: WrappedRecap }) {
	const days = new Intl.DateTimeFormat(undefined, { weekday: "short" });
	const time = new Intl.DateTimeFormat(undefined, { hour: "numeric" });
	const hourLabel = (index: number) => time.format(new Date(2024, 0, 1, index));
	const busiestHour = recap.hours.indexOf(Math.max(...recap.hours));
	return (
		<div className="flex flex-col gap-6">
			<Facts
				facts={[
					[
						"Busiest day",
						recap.busiest &&
							`${formatDay(recap.busiest.key)} (${whole.format(recap.busiest.count)} plays)`,
					],
					[
						"Busiest hour",
						`${hourLabel(busiestHour)} to ${hourLabel((busiestHour + 1) % 24)}`,
					],
					[
						"Longest streak",
						recap.streak && (
							<>
								{whole.format(recap.streak.length)} days{" "}
								<span className="block text-xs text-muted-foreground">
									{formatDay(recap.streak.start)} to{" "}
									{formatDay(recap.streak.end)}
								</span>
							</>
						),
					],
				]}
			/>
			<Chart
				rows={recap.activity.rows.map((row) => ({
					...row,
					label: formatPeriod(row.label),
				}))}
				timeline
				title={`Plays by ${recap.activity.unit}`}
			/>
			<Chart
				rows={recap.weekdays.map((count, index) => ({
					label: days.format(new Date(2024, 0, index + 1)),
					count,
				}))}
				timeline
				title="Plays by weekday"
			/>
			<Chart
				rows={recap.hours.map((count, index) => ({
					label: hourLabel(index),
					count,
				}))}
				timeline
				title="Plays by hour"
			/>
		</div>
	);
}

function ReportSection({
	section,
	recap,
	insights,
	timezone,
	titleMode,
}: {
	section: WrappedSection;
	recap: WrappedRecap;
	insights: WrappedInsights;
	timezone: string;
	titleMode: TitleMode;
}) {
	const { total } = recap;
	const artistCredit = useMemo(
		() => wrappedCreditFormatter(recap.artists, titleMode),
		[recap.artists, titleMode],
	);
	if (section === "overview")
		return (
			<Facts
				facts={[
					["Total plays", whole.format(total)],
					["Songs", whole.format(recap.songs.length)],
					["Artists", whole.format(recap.artists.length)],
					["Albums", whole.format(recap.albums.length)],
					["Active days", whole.format(recap.activeDays)],
					["Plays per active day", decimal.format(total / recap.activeDays)],
					[
						"Busiest day",
						recap.busiest &&
							`${formatDay(recap.busiest.key)} (${whole.format(recap.busiest.count)} plays)`,
					],
				]}
			/>
		);
	if (section === "songs")
		return (
			<Ranking
				detail={(row) => (
					<>
						{row.credit && `${artistCredit(row.credit)} · `}
						{percent(row.count, total)} of plays
						<span className="block">{trackDates(row, timezone)}</span>
					</>
				)}
				rows={recap.songs}
				title={(track) => wrappedTrackLabel(track, titleMode)}
			/>
		);
	if (section === "artists")
		return (
			<>
				<Note>
					Each credited artist receives the full listening time for a
					collaboration.
				</Note>
				<Ranking
					detail={(row) =>
						creditDetails(row, recap.songs, titleMode, artistCredit)
					}
					rows={recap.artists}
					statistic={wrappedListeningLabel}
					title={(artist) => wrappedArtistLabel(artist, titleMode)}
				/>
			</>
		);
	if (section === "albums")
		return (
			<>
				<Note>
					Album information covers {percent(recap.albumPlays, total)} of plays.
					MusicBrainz groups known editions of the same album.
				</Note>
				<Ranking
					detail={(row) =>
						creditDetails(row, recap.songs, titleMode, artistCredit)
					}
					rows={recap.albums}
					statistic={wrappedListeningLabel}
					title={(album) =>
						wrappedTitleLabel(album.label, titleMode, album.alternateName)
					}
				/>
			</>
		);
	if (section === "habits") return <Habits recap={recap} />;
	if (section === "repeat")
		return (
			<div className="flex flex-col gap-4">
				<Facts
					facts={[
						[
							"Share of plays in your top 10",
							percent(recap.topTenPlays, total),
						],
						[
							"Biggest single-day replay",
							recap.replay
								? `${wrappedTrackLabel(recap.replay.track, titleMode)} (${whole.format(recap.replay.count)} plays on ${formatDay(recap.replay.day)})`
								: "No same-day repeats",
						],
					]}
				/>
				{recap.monthlyFavorites.length > 1 && (
					<details className="text-sm">
						<summary className="cursor-pointer font-medium">
							Most-played song by month
						</summary>
						<ul className="mt-2 divide-y divide-border">
							{recap.monthlyFavorites.map(({ month, track, count }) => (
								<li className="py-2" key={month}>
									<span className="block text-xs text-muted-foreground">
										{formatPeriod(month)}
									</span>
									{wrappedTrackLabel(track, titleMode)}
									{track.credit && ` · ${artistCredit(track.credit)}`} (
									{whole.format(count)} plays)
								</li>
							))}
						</ul>
					</details>
				)}
			</div>
		);
	if (section === "genres" && insights.genres) {
		const { genres, classified, periods, unavailable } = insights.genres;
		return (
			<div className="flex flex-col gap-4">
				<Note>
					MusicBrainz genres cover {whole.format(classified)} of{" "}
					{whole.format(total)} plays ({percent(classified, total)}). Each
					classified play is split across up to three genres.
				</Note>
				{unavailable && (
					<Note>
						Some genre metadata couldn’t be loaded. Generate again to retry
						those lookups.
					</Note>
				)}
				{genres.length ? (
					<Chart
						format={(value) => percent(value, classified)}
						label="Share of classified plays"
						rows={genres.slice(0, 12)}
						title="Genre mix"
					/>
				) : (
					<Note>No usable genre tags were available.</Note>
				)}
				{periods.length > 1 && (
					<details className="text-sm">
						<summary className="cursor-pointer font-medium">
							Leading genres over time
						</summary>
						<ul className="mt-2 divide-y divide-border">
							{periods.map(({ key, genre, classified: count }) => (
								<li className="py-2" key={key}>
									{formatPeriod(key)} · {genre.label} (
									{percent(genre.count, count)} of classified plays)
								</li>
							))}
						</ul>
					</details>
				)}
			</div>
		);
	}
	if (section === "rarity" && insights.rarity) {
		const { share, rare, covered, tracks, gems, unavailable, checkedAt } =
			insights.rarity;
		return (
			<div className="flex flex-col gap-4">
				{share !== null && (
					<Facts
						facts={[
							[
								"Share of eligible plays under 1,000 listeners",
								percent(rare, covered),
							],
							["Eligible plays under 1,000 listeners", whole.format(rare)],
						]}
					/>
				)}
				<Note>
					All-time unique listener counts across ListenBrainz, checked{" "}
					{new Date(checkedAt).toLocaleDateString(undefined, {
						dateStyle: "medium",
					})}
					. Counts cover {whole.format(covered)} of {whole.format(total)} plays
					across {whole.format(tracks)} songs.
				</Note>
				{share === null && (
					<Note>
						The overall share needs listener counts for at least half the plays
						and five distinct recordings.
					</Note>
				)}
				{unavailable && (
					<Note>
						Some listener counts couldn’t be loaded. Generate again to retry
						them.
					</Note>
				)}
				{gems.length > 0 && (
					<div>
						<h3 className="mb-1 text-sm font-semibold">
							Lowest-audience songs you played at least twice
						</h3>
						<Ranking
							detail={(row) => (
								<>
									{row.credit && `${artistCredit(row.credit)} · `}
									{whole.format(row.listeners)} ListenBrainz{" "}
									{row.listeners === 1 ? "listener" : "listeners"}
								</>
							)}
							rows={gems.map(({ track, listeners }) => ({
								...track,
								listeners,
							}))}
							title={(track) =>
								wrappedTrackLabel(
									recap.songs.find(({ id }) => id === track.id) ?? track,
									titleMode,
								)
							}
						/>
					</div>
				)}
			</div>
		);
	}
	if (section === "eras" && insights.eras) {
		const { classified, unavailable, decades, oldest, newest } = insights.eras;
		return (
			<div className="flex flex-col gap-4">
				<Note>
					Release years cover {whole.format(classified)} of{" "}
					{whole.format(total)} plays ({percent(classified, total)}). The
					earliest known release date takes priority.
				</Note>
				{unavailable && (
					<Note>
						Some release dates couldn’t be loaded. Generate again to retry them.
					</Note>
				)}
				{oldest && newest && (
					<Facts
						facts={[
							["Oldest release", `${oldest.title} (${oldest.year})`],
							["Newest release", `${newest.title} (${newest.year})`],
						]}
					/>
				)}
				{decades.length ? (
					<Chart rows={decades} title="Plays by release decade" />
				) : (
					<Note>No usable release dates were available.</Note>
				)}
			</div>
		);
	}
	return null;
}

export function WrappedReport({
	recap: savedRecap,
	insights,
	sections,
	range,
	soundtrack,
	username,
}: {
	recap: WrappedRecap;
	insights: WrappedInsights;
	sections: WrappedSection[];
	range: WrappedRange;
	soundtrack: SavedWrappedCue[];
	username: string;
}) {
	const [{ titleMode }] = useSettings();
	const namedRecap = useMemo(
		() => wrappedRecapWithSoundtrackNames(savedRecap, soundtrack),
		[savedRecap, soundtrack],
	);
	const [prepared, setPrepared] = useState<{
		source: WrappedRecap;
		recap: WrappedRecap;
	}>();
	useEffect(() => {
		if (!sections.includes("artists")) return;
		const controller = new AbortController();
		void fillWrappedArtistProfiles(namedRecap, controller.signal).then(
			(recap) => {
				if (!controller.signal.aborted)
					setPrepared({ source: namedRecap, recap });
			},
			() => undefined,
		);
		return () => controller.abort();
	}, [namedRecap, sections]);
	const recap = prepared?.source === namedRecap ? prepared.recap : namedRecap;
	const order: WrappedSection[] = [
		"songs",
		"artists",
		"albums",
		"genres",
		"rarity",
		"overview",
		"habits",
		"repeat",
		"eras",
	];
	const highlight = order
		.filter((section) => sections.includes(section))
		.map((section) => Highlights({ section, recap, insights, titleMode }))
		.find(Boolean);
	const selected = WRAPPED_SECTIONS.filter(({ id }) => sections.includes(id));
	return (
		<>
			<header className="relative isolate flex min-h-56 flex-col justify-between overflow-hidden rounded-3xl bg-wrapped-sleeve p-5 text-wrapped-ink sm:min-h-64 sm:p-8">
				{highlight?.cover ? (
					<Artwork
						className="absolute -right-4 -bottom-4 -z-10 hidden w-1/3 rotate-6 rounded-lg opacity-85 lg:grid"
						cover={highlight.cover}
						highResolution
						key={highlight.cover}
					/>
				) : (
					<div
						aria-hidden="true"
						className="wrapped-vinyl absolute -right-15 -bottom-30 -z-10 hidden size-82 items-center justify-center rounded-full lg:flex"
					>
						<div className="grid size-27 place-items-center rounded-full bg-wrapped-label">
							<div className="size-3 rounded-full bg-wrapped-ink" />
						</div>
					</div>
				)}
				<div className="max-w-full lg:max-w-[66%]">
					<h1 className="text-base font-semibold">{username}’s Wrapped</h1>
					<p className="mt-1 text-xs">
						<RangeLabel range={range} />
					</p>
					<p className="mt-7 wrap-break-word text-3xl leading-tight font-bold tracking-tight sm:text-5xl">
						{highlight?.title ??
							(recap.total
								? "Your listening recap"
								: "No listens in this range")}
					</p>
					{highlight && (
						<p className="mt-2 text-sm sm:text-base">{highlight.subtitle}</p>
					)}
				</div>
			</header>
			{recap.total > 0 && (
				<nav aria-label="Wrapped sections" className="flex flex-wrap gap-1">
					{selected.map(({ id, title }) => (
						<Button
							key={id}
							onClick={() => {
								const target = document.getElementById(`wrapped-${id}`);
								target?.focus({ preventScroll: true });
								target?.scrollIntoView({ block: "start" });
							}}
							size="sm"
							variant="ghost"
						>
							{title}
						</Button>
					))}
				</nav>
			)}
			{recap.total > 0 ? (
				selected.map(({ id, title }) => (
					<section
						aria-labelledby={`wrapped-title-${id}`}
						className="flex scroll-mt-5 flex-col gap-4 rounded-2xl border border-border bg-card p-4 outline-ring focus-visible:outline-2 sm:p-6"
						id={`wrapped-${id}`}
						key={id}
						tabIndex={-1}
					>
						<h2
							className="text-xl font-semibold tracking-tight"
							id={`wrapped-title-${id}`}
						>
							{title}
						</h2>
						<ReportSection
							insights={insights}
							recap={recap}
							section={id}
							timezone={range.timezone}
							titleMode={titleMode}
						/>
					</section>
				))
			) : (
				<Note>
					Choose a different date range to look for earlier or later listens.
				</Note>
			)}
		</>
	);
}
