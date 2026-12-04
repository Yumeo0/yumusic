import { Copy, Disc3, Share2 } from "lucide-react";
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
import { showToast } from "@/lib/stores/toast";
import { IS_MOBILE } from "@/lib/utils/tauri";
import type { TitleMode } from "@/lib/utils/title";
import { wrappedSummaryCovers } from "@/lib/wrapped/artwork";
import {
	type WrappedArtworkColors,
	wrappedRecapColorways,
} from "@/lib/wrapped/colors";
import { wrappedArtistLabel, wrappedTrackLabel } from "@/lib/wrapped/display";
import { wrappedRarity } from "@/lib/wrapped/rarity";
import { type WrappedSnapshot, wrappedYear } from "@/lib/wrapped/saved";
import { WrappedArtwork } from "./wrapped-cover";
import "./wrapped-summary.css";

const MARQUEE_PEAK_RATE = 4.8;
const MARQUEE_RISE_MS = 260;
const MARQUEE_COOLDOWN_MS = 1_550;
const number = new Intl.NumberFormat(undefined);
const date = new Intl.DateTimeFormat(undefined, {
	dateStyle: "medium",
	timeZone: "UTC",
});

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

function recapCard(
	username: string,
	{ range, recap, insights, sections }: WrappedSnapshot,
	artwork: ReadonlyMap<string, HTMLImageElement> | null,
	titleMode: TitleMode,
) {
	const formatDay = (day: string) => date.format(new Date(`${day}T12:00:00Z`));
	const year = wrappedYear(range);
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
		period: year
			? String(year)
			: range.from
				? `${formatDay(range.from)} – ${formatDay(range.through)}`
				: `Through ${formatDay(range.through)}`,
		time: number.format(timed ? minutes : recap.total),
		timeLabel: timed ? "Minutes listened" : "Plays",
		covers,
		lists: [
			{
				label: "Top songs",
				rows: recap.songs
					.slice(0, 5)
					.map((track) => ({
						id: track.id,
						label: wrappedTrackLabel(track, titleMode),
					})),
			},
			{
				label: "Top artists",
				rows: recap.artists.slice(0, 5).map((artist) => ({
					id: artist.id,
					label: wrappedArtistLabel(artist, titleMode),
				})),
			},
		],
		facts: [
			...(timed ? [{ label: "Plays", value: number.format(recap.total) }] : []),
			{ label: "Active days", value: number.format(recap.activeDays) },
			...(recap.albums[0]
				? [{ label: "Top album", value: recap.albums[0].label }]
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
	size: number,
) {
	const crop = Math.min(image.naturalWidth, image.naturalHeight);
	context.drawImage(
		image,
		(image.naturalWidth - crop) / 2,
		(image.naturalHeight - crop) / 2,
		crop,
		crop,
		8,
		8,
		size - 16,
		size - 16,
	);
}

function recapPng(
	data: ReturnType<typeof recapCard>,
	{
		ink,
		paper,
		soft,
		hero,
		heroText,
		heroDetail,
		highlight,
		rule,
		muted,
	}: ReturnType<typeof wrappedRecapColorways>[number],
) {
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
	const display = '"Barlow Condensed", system-ui, sans-serif';
	context.fillStyle = paper;
	context.fillRect(0, 0, canvas.width, canvas.height);
	context.save();
	context.beginPath();
	context.rect(0, 0, canvas.width, 486);
	context.clip();
	context.fillStyle = hero;
	context.fillRect(0, 0, canvas.width, 486);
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
	context.fillRect(0, 481, canvas.width, 5);
	draw(`${data.username}’s`, 68, 91, 39, 700, heroDetail, 505);
	draw("Wrapped", 63, 206, 132, 800, heroText, 515, display);
	draw(data.time, 66, 371, 115, 800, highlight, 498, display);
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
		drawSquareCover(context, image, side);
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
	for (const [column, { label, rows }] of data.lists.entries()) {
		const x = 68 + column * 485;
		draw(label, x, 578, 49, 750, ink, 440, display);
		if (!rows.length) draw("No entries", x, 645, 29, 600, muted, 440);
		for (const [index, { label: title }] of rows.entries()) {
			const y = 642 + 56 * index;
			draw(String(index + 1).padStart(2, "0"), x, y, 25, 750, muted, 38);
			draw(title, x + 47, y, 33, 600, ink, 410);
		}
	}
	context.fillStyle = rule;
	context.fillRect(68, 922, 944, 2);
	const factSpacing = data.facts.length > 4 ? 83 : 104;
	for (const [index, { label, value }] of data.facts.entries()) {
		const x = 68 + (index % 2) * 485;
		const y = 979 + Math.floor(index / 2) * factSpacing;
		draw(label, x, y, 27, 650, muted, 440);
		draw(value, x, y + 43, 42, 750, ink, 440, display);
	}
	context.fillStyle = soft;
	context.fillRect(0, 1211, canvas.width, 139);
	draw("YuMusic", 68, 1295, 39, 750, ink, 192, display);
	context.textAlign = "right";
	draw(data.period, 1012, 1294, 33, 650, ink, 742);
	return canvas;
}

function pngBlob(canvas: HTMLCanvasElement) {
	return new Promise<Blob>((resolve, reject) => {
		canvas.toBlob((blob) => {
			if (blob) resolve(blob);
			else reject(new Error("Image export is unavailable"));
		}, "image/png");
	});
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

	async function share() {
		if (preview) {
			celebrate();
			return;
		}
		try {
			const canvas = recapPng(data, colorway);
			if (!IS_MOBILE) {
				// Hand the pending PNG to the clipboard during the click gesture.
				await navigator.clipboard.write([
					new ClipboardItem({ "image/png": pngBlob(canvas) }),
				]);
				showToast("Recap image copied to clipboard");
				celebrate();
				return;
			}
			const filename = `YuMusic-Wrapped-${snapshot.range.through}.png`;
			const url = canvas.toDataURL("image/png");
			if (navigator.canShare && navigator.share) {
				const binary = atob(url.slice(url.indexOf(",") + 1));
				const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
				const file = new File([bytes], filename, { type: "image/png" });
				if (navigator.canShare({ files: [file] })) {
					try {
						await navigator.share({ files: [file] });
						celebrate();
						return;
					} catch (error) {
						if (error instanceof DOMException && error.name === "AbortError")
							return;
					}
				}
			}
			const link = document.createElement("a");
			link.href = url;
			link.download = filename;
			link.click();
			celebrate();
		} catch (error) {
			if (!(error instanceof DOMException && error.name === "AbortError"))
				showToast(
					IS_MOBILE
						? "Could not share recap image"
						: "Could not copy recap image",
				);
		}
	}

	const ShareIcon = IS_MOBILE ? Share2 : Copy;
	return (
		<div className="wrapped-finale" ref={finale}>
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
				<Button
					className="wrapped-story-playback"
					onClick={share}
					size="lg"
					title={preview || IS_MOBILE ? undefined : "Copy recap image"}
				>
					<ShareIcon
						aria-hidden="true"
						className="size-[1.125rem] shrink-0"
						strokeWidth={1.75}
					/>{" "}
					{preview ? "Preview share animation" : "Share recap"}
				</Button>
			</div>
			<div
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
					<div
						aria-hidden="true"
						className="wrapped-summary-confetti"
						key={burst}
					>
						{confetti.map(({ id, style }) => (
							<i
								key={id}
								style={{
									...style,
									background: [
										colorway.highlight,
										colorway.soft,
										colorway.paper,
									][id % 3],
								}}
							/>
						))}
					</div>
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
							{[...data.covers].reverse().map(({ image, source }, index) => {
								const { angle, color, size, x, y } =
									sleeves[3 - data.covers.length + index];
								return (
									<img
										alt=""
										key={source}
										src={image.src}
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
							{!data.covers.length && (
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
			</div>
		</div>
	);
}
