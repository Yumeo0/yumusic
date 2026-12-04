import { Disc3 } from "lucide-react";
import {
	type RefObject,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { type WrappedSnapshot, wrappedYear } from "@/lib/wrapped/saved";
import type { WrappedChapter } from "@/lib/wrapped/story";
import { WrappedCover } from "./wrapped-cover";
import "./wrapped-opening-record.css";

const DISC_VIEWBOX_SIZE = 1000;
const TITLE_SIZE = 59;
const DATE_SIZE = 23;
const YEAR_SIZE = 135;
const WRAPPED_SUFFIX = "’s Wrapped";
const graphemes = new Intl.Segmenter();
const compactDate = new Intl.DateTimeFormat(undefined, {
	day: "numeric",
	month: "short",
	timeZone: "UTC",
	year: "numeric",
});

function describeRange({ from, through }: WrappedSnapshot["range"]) {
	const end = new Date(`${through}T12:00:00Z`);
	return from
		? compactDate.formatRange(new Date(`${from}T12:00:00Z`), end)
		: `Through ${compactDate.format(end)}`;
}

type FittedLabel = { text: string; size: number };

function fitRecordText(
	context: CanvasRenderingContext2D,
	label: SVGTextElement,
	text: string,
	preferred: number,
	available: number,
	minimum = 0,
): FittedLabel {
	const style = getComputedStyle(label);
	const font = `${style.fontStyle} ${style.fontWeight}`;
	const family = style.fontFamily;
	const tracking =
		Number.parseFloat(style.letterSpacing) /
			Number.parseFloat(style.fontSize) || 0;
	const measure = (value: string, size: number) => {
		context.font = `${font} ${size}px ${family}`;
		return (
			context.measureText(value).width +
			Math.max(0, Array.from(value).length - 1) * tracking * size
		);
	};
	const length = measure(text, preferred);
	const size =
		length > available ? (preferred * available) / length : preferred;
	if (size >= minimum) return { text, size };

	const suffix = text.endsWith(WRAPPED_SUFFIX) ? WRAPPED_SUFFIX : "";
	const name = text.slice(0, text.length - suffix.length);
	const letters = Array.from(graphemes.segment(name), ({ segment }) => segment);
	if (letters.length <= 16) return { text, size };
	const truncate = (count: number) =>
		`${letters.slice(0, count).join("")}…${suffix}`;
	let low = 0;
	let high = letters.length;
	while (low < high) {
		const count = Math.ceil((low + high) / 2);
		if (measure(truncate(count), minimum) <= available) low = count;
		else high = count - 1;
	}
	const short = truncate(low);
	return {
		text: short,
		size: Math.min(minimum, (minimum * available) / measure(short, minimum)),
	};
}

function containRecordText(text: SVGTextElement, size: number, width: number) {
	const center = DISC_VIEWBOX_SIZE / 2;
	for (let pass = 0; pass < 3; pass++) {
		text.style.fontSize = `${size}px`;
		const bounds = text.getBBox();
		const span =
			2 * Math.max(center - bounds.x, bounds.x + bounds.width - center);
		if (!bounds.width || span <= width) return;
		size = (size * width) / span;
	}
	text.style.fontSize = `${size}px`;
}

export function WrappedOpeningRecord({
	ref,
	chapter,
	range,
}: {
	ref: RefObject<HTMLDivElement | null>;
	chapter: WrappedChapter;
	range: WrappedSnapshot["range"];
}) {
	const paths = useId();
	const disc = useRef<HTMLDivElement>(null);
	const title = useRef<SVGTextElement>(null);
	const periodLabel = useRef<SVGTextElement>(null);
	const [labels, setLabels] = useState<{
		title: FittedLabel;
		period: FittedLabel;
		available: number;
	}>();
	const year = wrappedYear(range);
	const period = year === null ? describeRange(range) : String(year);
	const periodSize = year === null ? DATE_SIZE : YEAR_SIZE;
	const headline = chapter.headline;
	const cover = chapter.art;

	useLayoutEffect(() => {
		const overlay = ref.current;
		const record = disc.current;
		const titleText = title.current;
		const periodText = periodLabel.current;
		if (!overlay || !record || !titleText || !periodText) return;
		const context = document.createElement("canvas").getContext("2d");
		if (!context) return;
		let mounted = true;
		const fit = () => {
			const diameter = record.offsetWidth;
			const usableWidth = overlay.clientWidth - 48;
			if (!diameter || usableWidth <= 0) return;
			const unitsPerPixel = DISC_VIEWBOX_SIZE / diameter;
			const available = usableWidth * unitsPerPixel;
			// Measure the intact string before laying it on a path that can hide glyphs.
			setLabels({
				available,
				title: fitRecordText(
					context,
					titleText,
					headline,
					TITLE_SIZE,
					Math.min(available, 714),
					19 * unitsPerPixel,
				),
				period: fitRecordText(
					context,
					periodText,
					period,
					periodSize,
					Math.min(available, 530),
				),
			});
		};
		const observer = new ResizeObserver(fit);
		observer.observe(overlay);
		observer.observe(record);
		document.fonts.addEventListener("loadingdone", fit);
		void document.fonts.ready.then(() => {
			if (mounted) fit();
		});
		fit();
		return () => {
			mounted = false;
			observer.disconnect();
			document.fonts.removeEventListener("loadingdone", fit);
		};
	}, [headline, period, periodSize, ref]);

	useLayoutEffect(() => {
		const titleText = title.current;
		const periodText = periodLabel.current;
		if (!labels || !titleText || !periodText) return;
		const contain = () => {
			containRecordText(titleText, labels.title.size, labels.available);
			containRecordText(periodText, labels.period.size, labels.available);
		};
		contain();
		const frame = requestAnimationFrame(contain);
		return () => cancelAnimationFrame(frame);
	}, [labels]);

	return (
		<div aria-hidden="true" className="wrapped-opening-record" ref={ref}>
			<div className="wrapped-opening-sleeve wrapped-opening-sleeve-back" />
			<div className="wrapped-opening-disc-track">
				<div className="wrapped-opening-disc-anchor">
					<div className="wrapped-opening-disc" ref={disc}>
						<div className="wrapped-opening-disc-label">
							<Disc3 className="size-1/3 opacity-55" strokeWidth={0.9} />
							{cover && (
								<WrappedCover
									className="wrapped-opening-cover"
									key={cover}
									loading="eager"
									selected
									src={cover}
								/>
							)}
							<span className="wrapped-opening-spindle" />
						</div>
						<svg
							aria-hidden="true"
							className="wrapped-opening-lettering"
							viewBox={`0 0 ${DISC_VIEWBOX_SIZE} ${DISC_VIEWBOX_SIZE}`}
						>
							<defs>
								<path
									d="M 130 500 A 370 370 0 0 1 870 500"
									id={`${paths}-title`}
								/>
								{year === null && (
									<path
										d="M 200 500 A 300 300 0 0 1 800 500"
										id={`${paths}-date`}
									/>
								)}
							</defs>
							<text
								className="wrapped-opening-title"
								ref={title}
								style={{ fontSize: labels?.title.size ?? TITLE_SIZE }}
								textAnchor="middle"
							>
								<textPath href={`#${paths}-title`} startOffset="50%">
									{labels?.title.text ?? headline}
								</textPath>
							</text>
							<text
								className={
									year === null
										? "wrapped-opening-date"
										: "wrapped-opening-year"
								}
								ref={periodLabel}
								style={{ fontSize: labels?.period.size ?? periodSize }}
								textAnchor="middle"
								x={year === null ? undefined : DISC_VIEWBOX_SIZE / 2}
								y={year === null ? undefined : 278}
							>
								{year === null ? (
									<textPath href={`#${paths}-date`} startOffset="50%">
										{labels?.period.text ?? period}
									</textPath>
								) : (
									period
								)}
							</text>
						</svg>
						{chapter.caption && (
							<p
								className="wrapped-opening-caption"
								data-year={year ?? undefined}
							>
								{chapter.caption}
							</p>
						)}
					</div>
				</div>
			</div>
			<div className="wrapped-opening-sleeve wrapped-opening-sleeve-front">
				{cover && (
					<WrappedCover
						className="wrapped-opening-cover"
						key={cover}
						loading="eager"
						selected
						src={cover}
					/>
				)}
			</div>
		</div>
	);
}
