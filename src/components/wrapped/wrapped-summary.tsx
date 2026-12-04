import { Check, Copy, Disc3, Share2 } from "lucide-react";
import {
	type CSSProperties,
	useContext,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { Button } from "@/components/ui/button";
import { prefersReducedMotion } from "@/lib/motion/spring";
import { IS_MOBILE } from "@/lib/utils/tauri";
import type { TitleMode } from "@/lib/utils/title";
import { wrappedSummaryCovers, wrappedTrackCover } from "@/lib/wrapped/artwork";
import {
	type WrappedArtworkColors,
	wrappedRecapColorways,
} from "@/lib/wrapped/colors";
import {
	wrappedArtistLabel,
	wrappedListeningLabel,
	wrappedTitleLabel,
	wrappedTrackLabel,
} from "@/lib/wrapped/display";
import { wrappedRarity } from "@/lib/wrapped/rarity";
import { type WrappedSnapshot, wrappedYear } from "@/lib/wrapped/saved";
import { shareWrappedImage } from "@/lib/wrapped/share-image";
import type { WrappedChapter } from "@/lib/wrapped/story";
import { WrappedChapterBody } from "./wrapped-chapter-body";
import {
	loadWrappedCover,
	WrappedArtwork,
	WrappedCover,
} from "./wrapped-cover";
import "./wrapped-summary.css";

const MARQUEE_PEAK_RATE = 4.8;
const MARQUEE_RISE_MS = 260;
const MARQUEE_COOLDOWN_MS = 1_550;
const number = new Intl.NumberFormat(undefined);
const date = new Intl.DateTimeFormat(undefined, {
	dateStyle: "medium",
	timeZone: "UTC",
});
const displayFont = '"Barlow Condensed", system-ui, sans-serif';
type Colorway = ReturnType<typeof wrappedRecapColorways>[number];
type ShareArtwork = ReadonlyMap<string, HTMLImageElement> | null;
type RenderShare = (artwork: ShareArtwork) => HTMLCanvasElement;

function sharePeriod(range: WrappedSnapshot["range"]) {
	const formatDay = (day: string) => date.format(new Date(`${day}T12:00:00Z`));
	const year = wrappedYear(range);
	if (year) return String(year);
	return range.from
		? `${formatDay(range.from)} – ${formatDay(range.through)}`
		: `Through ${formatDay(range.through)}`;
}

// Both the on-screen sleeve and exported image use the same artwork geometry.
const sleeves = [
	{ x: 27, y: 13, size: 68, angle: 12, color: "highlight" },
	{ x: 22, y: 3, size: 74, angle: 3, color: "soft" },
	{ x: 5, y: 19, size: 82, angle: -12, color: "paper" },
] as const;

const confetti = Array.from({ length: 22 }, (_, index) => {
	const angle = (index / 22) * Math.PI * 2;
	const x = Math.cos(angle);
	const y = Math.sin(angle);
	const edge = 50 / Math.max(Math.abs(x), Math.abs(y));
	return {
		id: index,
		style: {
			left: `${50 + x * edge * 0.96}%`,
			top: `${50 + y * edge * 0.96}%`,
			"--flight-x": `${x * (55 + (index % 5) * 13)}px`,
			"--flight-y": `${y * (53 + (index % 6) * 14)}px`,
			"--spin": `${(index % 2 ? -1 : 1) * (150 + index * 13)}deg`,
			"--delay": `${(index % 5) * 20}ms`,
		} as CSSProperties,
	};
});

function WrappedConfetti({
	colors,
	fromButton = false,
}: {
	colors: [string, string, string];
	fromButton?: boolean;
}) {
	return (
		<span
			aria-hidden="true"
			className="wrapped-summary-confetti"
			data-button={fromButton || undefined}
		>
			{confetti.map(({ id, style }) => (
				<i
					key={id}
					style={{ ...style, background: colors[id % colors.length] }}
				/>
			))}
		</span>
	);
}

function recapCard(
	username: string,
	{ range, recap, insights, sections }: WrappedSnapshot,
	artwork: ReadonlyMap<string, HTMLImageElement> | null,
	titleMode: TitleMode,
) {
	const timed = recap.timedListens;
	const minutes = Math.round(recap.listeningSeconds / 60);
	const rarity = sections.includes("rarity")
		? wrappedRarity(insights.rarity?.share)
		: undefined;
	const covers = wrappedSummaryCovers(recap)
		.flatMap((source) => {
			const image = artwork?.get(source);
			return image ? [{ image, source }] : [];
		})
		.slice(0, sleeves.length);
	return {
		username,
		title: `${username}’s Wrapped`,
		period: sharePeriod(range),
		time: number.format(timed ? minutes : recap.total),
		timeLabel: timed ? "Minutes listened" : "Plays",
		covers,
		lists: [
			{
				label: "Top songs",
				portraits: false,
				rows: recap.songs.slice(0, 5).map((track) => ({
					id: track.id,
					label: wrappedTrackLabel(track, titleMode),
					image: artwork?.get(wrappedTrackCover(track) ?? ""),
				})),
			},
			{
				label: "Top artists",
				portraits: true,
				rows: recap.artists.slice(0, 5).map((artist) => ({
					id: artist.id,
					label: wrappedArtistLabel(artist, titleMode),
					image: artwork?.get(artist.cover ?? ""),
				})),
			},
		],
		facts: [
			...(timed ? [{ label: "Plays", value: number.format(recap.total) }] : []),
			{ label: "Active days", value: number.format(recap.activeDays) },
			...(recap.albums[0]
				? [
						{
							label: "Top album",
							value: wrappedTitleLabel(
								recap.albums[0].label,
								titleMode,
								recap.albums[0].alternateName,
							),
						},
					]
				: []),
			...(insights.genres?.genres[0]
				? [{ label: "Top genre", value: insights.genres.genres[0].label }]
				: []),
			...(rarity ? [{ label: "Taste rarity", value: rarity.title }] : []),
		],
	};
}

function drawSquareCover(
	context: CanvasRenderingContext2D,
	image: HTMLImageElement,
	x: number,
	y: number,
	size: number,
	round = false,
) {
	const crop = Math.min(image.naturalWidth, image.naturalHeight);
	if (round) {
		context.save();
		context.beginPath();
		context.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
		context.clip();
	}
	context.drawImage(
		image,
		(image.naturalWidth - crop) / 2,
		(image.naturalHeight - crop) / 2,
		crop,
		crop,
		x,
		y,
		size,
		size,
	);
	if (round) context.restore();
}

function shareCanvas({ ink, paper }: Colorway) {
	const canvas = document.createElement("canvas");
	canvas.width = 1080;
	canvas.height = 1350;
	const context = canvas.getContext("2d");
	if (!context) throw new Error("Image export is unavailable");
	const draw = (
		value: string,
		x: number,
		y: number,
		size: number,
		weight: number,
		color = ink,
		width = 936,
		font = "system-ui, sans-serif",
	) => {
		context.fillStyle = color;
		context.font = `${weight} ${size}px ${font}`;
		const letters = [...value];
		let fitted = value;
		while (letters.length && context.measureText(fitted).width > width) {
			letters.pop();
			fitted = `${letters.join("")}…`;
		}
		context.fillText(fitted, x, y);
	};
	context.fillStyle = paper;
	context.fillRect(0, 0, canvas.width, canvas.height);
	return { canvas, context, draw };
}

function drawShareHero(
	context: CanvasRenderingContext2D,
	{ hero, heroText, highlight }: Colorway,
	height: number,
) {
	context.save();
	context.beginPath();
	context.rect(0, 0, context.canvas.width, height);
	context.clip();
	context.fillStyle = hero;
	context.fillRect(0, 0, context.canvas.width, height);
	context.strokeStyle = heroText;
	context.globalAlpha = 0.16;
	context.lineWidth = 2;
	for (let radius = 240; radius <= 780; radius += 18) {
		context.beginPath();
		context.arc(940, 70, radius, 0, Math.PI * 2);
		context.stroke();
	}
	context.globalAlpha = 1;
	context.fillStyle = highlight;
	context.fillRect(0, height - 5, context.canvas.width, 5);
	context.restore();
}

function drawShareFooter(
	{ canvas, context, draw }: ReturnType<typeof shareCanvas>,
	{ ink, soft }: Colorway,
	period: string,
) {
	context.fillStyle = soft;
	context.fillRect(0, 1211, canvas.width, 139);
	draw("YuMusic", 68, 1295, 39, 750, ink, 192, displayFont);
	context.textAlign = "right";
	draw(period, 1012, 1294, 33, 650, ink, 742);
}

function recapPng(data: ReturnType<typeof recapCard>, colorway: Colorway) {
	const { ink, paper, soft, heroText, heroDetail, highlight, rule, muted } =
		colorway;
	const image = shareCanvas(colorway);
	const { canvas, context, draw } = image;
	drawShareHero(context, colorway, 486);
	context.save();
	context.beginPath();
	context.rect(0, 0, canvas.width, 486);
	context.clip();
	draw(`${data.username}’s`, 68, 91, 39, 700, heroDetail, 505);
	draw("Wrapped", 63, 206, 132, 800, heroText, 515, displayFont);
	draw(data.time, 66, 371, 115, 800, highlight, 498, displayFont);
	draw(data.timeLabel, 70, 418, 32, 650, heroText, 496);
	const sleeveColors = { highlight, soft, paper };
	for (const [index, { image }] of [...data.covers].reverse().entries()) {
		const { x, y, size, angle, color } =
			sleeves[3 - data.covers.length + index];
		const side = size * 4;
		context.save();
		context.translate(630 + x * 4 + side / 2, 19 + y * 4 + side / 2);
		context.rotate((angle * Math.PI) / 180);
		context.translate(-side / 2, -side / 2);
		context.fillStyle = sleeveColors[color];
		context.fillRect(0, 0, side, side);
		drawSquareCover(context, image, 8, 8, side - 16);
		context.restore();
	}
	if (!data.covers.length) {
		context.save();
		context.translate(820, 245);
		context.fillStyle = soft;
		context.beginPath();
		context.arc(0, 0, 130, 0, Math.PI * 2);
		context.fill();
		context.strokeStyle = ink;
		for (const radius of [108, 89, 69, 31]) {
			context.beginPath();
			context.arc(0, 0, radius, 0, Math.PI * 2);
			context.stroke();
		}
		context.restore();
	}
	context.restore();
	for (const [column, { label, portraits, rows }] of data.lists.entries()) {
		const x = 68 + column * 485;
		const hasArtwork = rows.some(({ image }) => image);
		const labelOffset = hasArtwork ? 99 : 47;
		draw(label, x, 578, 49, 750, ink, 440, displayFont);
		if (!rows.length) draw("No entries", x, 645, 29, 600, muted, 440);
		for (const [index, { label: title, image }] of rows.entries()) {
			const y = 642 + 56 * index;
			draw(String(index + 1).padStart(2, "0"), x, y, 25, 750, muted, 38);
			if (image) drawSquareCover(context, image, x + 47, y - 32, 40, portraits);
			draw(title, x + labelOffset, y, 33, 600, ink, 459 - labelOffset);
		}
	}
	context.fillStyle = rule;
	context.fillRect(68, 922, 944, 2);
	const factSpacing = data.facts.length > 4 ? 83 : 104;
	for (const [index, { label, value }] of data.facts.entries()) {
		const x = 68 + (index % 2) * 485;
		const y = 979 + Math.floor(index / 2) * factSpacing;
		draw(label, x, y, 27, 650, muted, 440);
		draw(value, x, y + 43, 42, 750, ink, 440, displayFont);
	}
	drawShareFooter(image, colorway, data.period);
	return canvas;
}

function rankingPng(
	chapter: WrappedChapter,
	username: string,
	range: WrappedSnapshot["range"],
	artwork: ReadonlyMap<string, HTMLImageElement> | null,
	colorway: Colorway,
) {
	const { ink, heroText, heroDetail, highlight, muted, rule } = colorway;
	const image = shareCanvas(colorway);
	const { canvas, context, draw } = image;
	const cover = artwork?.get(chapter.art ?? "");
	const portrait = chapter.id === "artists";
	drawShareHero(context, colorway, 365);
	const headingWidth = cover ? 655 : 944;
	draw(`${username}’s Wrapped`, 68, 123, 38, 700, heroDetail, headingWidth);
	draw(chapter.label, 63, 253, 115, 800, heroText, headingWidth, displayFont);
	if (cover) {
		context.save();
		context.translate(756, 54);
		context.fillStyle = highlight;
		context.fillRect(0, 0, 256, 256);
		drawSquareCover(context, cover, 8, 8, 240);
		context.restore();
	}

	const rows = [
		{
			label: chapter.headline,
			image: cover,
			detail: [chapter.alternateName, chapter.caption]
				.filter(Boolean)
				.join(" · "),
		},
		...(chapter.ranking ?? []).map(
			({ label, alternateName, note, count, listeningSeconds, cover }) => ({
				label,
				image: artwork?.get(cover ?? ""),
				detail: [
					alternateName,
					note,
					chapter.id === "songs"
						? `${number.format(count)} ${count === 1 ? "play" : "plays"}`
						: wrappedListeningLabel({ listeningSeconds }),
				]
					.filter(Boolean)
					.join(" · "),
			}),
		),
	];
	const labelX = rows.some(({ image }) => image) ? 290 : 166;
	for (const [index, { label, detail, image }] of rows.entries()) {
		const y = 486 + 150 * index;
		draw(
			String(index + 1).padStart(2, "0"),
			68,
			y,
			42,
			800,
			muted,
			75,
			displayFont,
		);
		if (image) drawSquareCover(context, image, 165, y - 57, 98, portrait);
		draw(label, labelX, y, 51, 750, ink, 1012 - labelX, displayFont);
		draw(detail, labelX + 2, y + 47, 31, 600, muted, 1010 - labelX);
		context.fillStyle = rule;
		context.fillRect(68, y + 77, 944, 2);
	}
	drawShareFooter(image, colorway, sharePeriod(range));
	return canvas;
}

async function renderWithShareArtwork(
	render: RenderShare,
	artwork: ShareArtwork,
	missing: string[],
	signal: AbortSignal,
) {
	const controller = new AbortController();
	const deadline = AbortSignal.any([signal, AbortSignal.timeout(2_400)]);
	const complete = new Map(artwork);
	try {
		await Promise.all(
			missing.map(async (source) => {
				const image = await loadWrappedCover(
					source,
					controller.signal,
					deadline,
				);
				if (image) complete.set(source, image);
			}),
		);
		signal.throwIfAborted();
		return render(complete);
	} finally {
		controller.abort();
	}
}

function WrappedShareButton({
	artworkSources,
	filename,
	imageLabel,
	renderImage,
	onShared,
	preview = false,
}: {
	artworkSources: readonly (string | undefined)[];
	filename: string;
	imageLabel: string;
	renderImage: RenderShare;
	onShared?: () => void;
	preview?: boolean;
}) {
	const artwork = useContext(WrappedArtwork);
	const [status, setStatus] = useState<
		"idle" | "preparing" | "shared" | "copied" | "failed"
	>("idle");
	const activeShare = useRef<AbortController>(null);
	useEffect(() => () => activeShare.current?.abort(), []);
	const [burst, setBurst] = useState(0);
	const sharing = status === "preparing";
	const successful = status === "shared" || status === "copied";
	const label = {
		idle: preview
			? "Preview share animation"
			: `Share ${imageLabel.toLowerCase()}`,
		preparing: "Preparing image…",
		shared: "Share sheet opened",
		copied: "Image copied",
		failed: IS_MOBILE ? "Could not share image" : "Could not copy image",
	}[status];
	useEffect(() => {
		if (status === "idle" || status === "preparing") return;
		let timer: number | undefined;
		const shareSheet = IS_MOBILE && status === "shared";
		function resetWhenVisible() {
			window.clearTimeout(timer);
			// Give the result its full display time after the share sheet closes.
			if (shareSheet && (document.hidden || !document.hasFocus())) return;
			timer = window.setTimeout(() => setStatus("idle"), 2_500);
		}
		resetWhenVisible();
		if (shareSheet) {
			window.addEventListener("blur", resetWhenVisible);
			window.addEventListener("focus", resetWhenVisible);
			document.addEventListener("visibilitychange", resetWhenVisible);
		}
		return () => {
			window.clearTimeout(timer);
			if (!shareSheet) return;
			window.removeEventListener("blur", resetWhenVisible);
			window.removeEventListener("focus", resetWhenVisible);
			document.removeEventListener("visibilitychange", resetWhenVisible);
		};
	}, [status]);

	async function share() {
		if (activeShare.current) return;
		if (preview) {
			onShared?.();
			return;
		}
		const controller = new AbortController();
		const { signal } = controller;
		activeShare.current = controller;
		setStatus("preparing");
		try {
			const missing = [
				...new Set(
					artworkSources.filter(
						(source): source is string => !!source && !artwork?.has(source),
					),
				),
			];
			const result = await shareWrappedImage(
				() => renderImage(artwork),
				filename,
				signal,
				missing.length
					? () => renderWithShareArtwork(renderImage, artwork, missing, signal)
					: undefined,
			);
			if (signal.aborted) return;
			setStatus(result ?? "idle");
			if (!result) return;
			if (onShared) onShared();
			else if (!prefersReducedMotion()) setBurst((count) => count + 1);
		} catch {
			if (!signal.aborted) setStatus("failed");
		} finally {
			activeShare.current = null;
		}
	}

	const Icon = successful ? Check : IS_MOBILE ? Share2 : Copy;
	return (
		<>
			<Button
				aria-busy={sharing || undefined}
				aria-disabled={sharing || undefined}
				className="wrapped-story-playback relative"
				onClick={share}
				size="lg"
				title={
					preview || IS_MOBILE
						? undefined
						: `Copy ${imageLabel.toLowerCase()} image`
				}
			>
				<Icon aria-hidden="true" data-icon="inline-start" strokeWidth={1.75} />
				{label}
				{burst > 0 && (
					<WrappedConfetti
						colors={[
							"var(--story-mark)",
							"var(--story-accent)",
							"var(--foreground)",
						]}
						fromButton
						key={burst}
					/>
				)}
			</Button>
			<span className="sr-only" role="status">
				{status !== "idle" && label}
			</span>
		</>
	);
}

export function WrappedRankingShare({
	artworkColors,
	chapter,
	range,
	username,
}: {
	artworkColors: WrappedArtworkColors;
	chapter: WrappedChapter;
	range: WrappedSnapshot["range"];
	username: string;
}) {
	const { art, id, label, ranking } = chapter;
	if (!ranking || (id !== "songs" && id !== "albums" && id !== "artists"))
		return null;
	return (
		<footer className="wrapped-summary-actions relative pb-4">
			<WrappedShareButton
				artworkSources={[art, ...ranking.map(({ cover }) => cover)]}
				filename={`YuMusic-Wrapped-${id}-${range.through}.png`}
				imageLabel={label}
				renderImage={(artwork) => {
					const colors = art ? artworkColors.get(art) : undefined;
					return rankingPng(
						chapter,
						username,
						range,
						artwork,
						wrappedRecapColorways(colors ? [colors] : [])[0],
					);
				}}
			/>
		</footer>
	);
}

export function WrappedSummary({
	artworkColors,
	username,
	snapshot,
	preview,
	titleMode,
}: {
	artworkColors: WrappedArtworkColors;
	username: string;
	snapshot: WrappedSnapshot;
	preview: boolean;
	titleMode: TitleMode;
}) {
	const artwork = useContext(WrappedArtwork);
	const data = recapCard(username, snapshot, artwork, titleMode);
	const coverSources = wrappedSummaryCovers(snapshot.recap).slice(
		0,
		sleeves.length,
	);
	const group = useId();
	const [selection, setSelection] = useState(0);
	const colorways = wrappedRecapColorways(
		data.covers.map(({ source }) => artworkColors.get(source) ?? []),
	);
	const colorway = colorways[selection] ?? colorways[0];
	const finale = useRef<HTMLDivElement>(null);
	const animationCleanup = useRef<(restoreRate: boolean) => void>(undefined);
	const [burst, setBurst] = useState(0);
	useEffect(() => () => animationCleanup.current?.(true), []);

	function celebrate() {
		const element = finale.current;
		if (!element || prefersReducedMotion()) return;
		animationCleanup.current?.(false);
		setBurst((count) => count + 1);
		const backdrop = element
			.closest('[data-chapter="finale"]')
			?.querySelector(".wrapped-background-type");
		const animations = backdrop?.getAnimations?.({ subtree: true }) ?? [];
		if (!animations.length) return;
		const initialRate = animations[0].playbackRate;
		let started: number | undefined;
		const duration = MARQUEE_RISE_MS + MARQUEE_COOLDOWN_MS;
		let frame = requestAnimationFrame(ramp);
		function ramp(now: number) {
			started ??= now;
			const elapsed = Math.max(0, now - started);
			const rise = Math.min(1, elapsed / MARQUEE_RISE_MS);
			const fall = Math.max(
				0,
				Math.min(1, (elapsed - MARQUEE_RISE_MS) / MARQUEE_COOLDOWN_MS),
			);
			const rate =
				elapsed < MARQUEE_RISE_MS
					? initialRate +
						(MARQUEE_PEAK_RATE - initialRate) * (1 - (1 - rise) ** 3)
					: 1 + (MARQUEE_PEAK_RATE - 1) * (1 - fall * fall * (3 - 2 * fall));
			for (const animation of animations) animation.updatePlaybackRate?.(rate);
			if (elapsed < duration) frame = requestAnimationFrame(ramp);
			else animationCleanup.current = undefined;
		}
		animationCleanup.current = (restoreRate) => {
			cancelAnimationFrame(frame);
			if (restoreRate)
				for (const animation of animations) animation.updatePlaybackRate?.(1);
		};
	}

	return (
		<div className="wrapped-finale" ref={finale}>
			<WrappedChapterBody
				className="wrapped-summary-display"
				style={
					{
						"--recap-paper": colorway.paper,
						"--recap-ink": colorway.ink,
						"--recap-hero": colorway.hero,
						"--recap-hero-text": colorway.heroText,
						"--recap-hero-detail": colorway.heroDetail,
						"--recap-highlight": colorway.highlight,
						"--recap-soft": colorway.soft,
						"--recap-muted": colorway.muted,
						"--recap-rule": colorway.rule,
					} as CSSProperties
				}
			>
				{burst > 0 && (
					<WrappedConfetti
						colors={[colorway.highlight, colorway.soft, colorway.paper]}
						key={burst}
					/>
				)}
				<article className="wrapped-summary">
					<header className="wrapped-summary-hero">
						<div className="wrapped-summary-heading">
							<h1 aria-label={data.title}>
								<span className="wrapped-summary-owner">{data.username}’s</span>
								Wrapped
							</h1>
							<div className="wrapped-summary-time">
								<strong>{data.time}</strong>
								<span>{data.timeLabel}</span>
							</div>
						</div>
						<div aria-hidden="true" className="wrapped-summary-sleeves">
							{coverSources.toReversed().map((source, index) => {
								const { angle, color, size, x, y } =
									sleeves[sleeves.length - coverSources.length + index];
								return (
									<WrappedCover
										key={source}
										src={source}
										style={{
											backgroundColor: colorway[color],
											left: `${x}%`,
											top: `${y}%`,
											width: `${size}%`,
											transform: `rotate(${angle}deg)`,
										}}
									/>
								);
							})}
							{!coverSources.length && (
								<Disc3
									className="wrapped-summary-no-cover"
									strokeWidth={0.75}
								/>
							)}
						</div>
					</header>
					<div className="wrapped-summary-details">
						<div className="wrapped-summary-ranks">
							{data.lists.map(({ label, rows }) => (
								<section key={label}>
									<h2>{label}</h2>
									{rows.length ? (
										// biome-ignore lint/a11y/noRedundantRoles: Preserve numbering semantics with custom markers in Safari.
										<ol aria-label={label} role="list">
											{rows.map(({ id, label }) => (
												<li key={id}>
													<span title={label}>{label}</span>
												</li>
											))}
										</ol>
									) : (
										<p>No entries</p>
									)}
								</section>
							))}
						</div>
						<dl className="wrapped-summary-facts">
							{data.facts.map(({ label, value }) => (
								<div key={label}>
									<dt>{label}</dt>
									<dd title={value}>{value}</dd>
								</div>
							))}
						</dl>
					</div>
					<footer className="wrapped-summary-footer">
						<b>YuMusic</b>
						<span className="wrapped-summary-period">{data.period}</span>
					</footer>
				</article>
			</WrappedChapterBody>
			<div className="wrapped-summary-actions">
				{colorways.length > 1 && (
					<fieldset className="wrapped-summary-colorways">
						<legend className="sr-only">Recap colorway</legend>
						{colorways.map(({ label, hero, highlight }, index) => (
							<label key={label} title={label}>
								<input
									aria-label={label}
									checked={index === selection}
									className="sr-only"
									name={group}
									onChange={() => setSelection(index)}
									type="radio"
								/>
								<span
									aria-hidden="true"
									style={{
										background: `linear-gradient(145deg, ${hero} 52%, ${highlight} 52%)`,
									}}
								/>
							</label>
						))}
					</fieldset>
				)}
				<WrappedShareButton
					artworkSources={[
						...coverSources,
						...snapshot.recap.songs.slice(0, 5).map(wrappedTrackCover),
						...snapshot.recap.artists.slice(0, 5).map(({ cover }) => cover),
					]}
					filename={`YuMusic-Wrapped-${snapshot.range.through}.png`}
					imageLabel="Recap"
					onShared={celebrate}
					preview={preview}
					renderImage={(artwork) =>
						recapPng(
							recapCard(username, snapshot, artwork, titleMode),
							colorway,
						)
					}
				/>
			</div>
		</div>
	);
}
