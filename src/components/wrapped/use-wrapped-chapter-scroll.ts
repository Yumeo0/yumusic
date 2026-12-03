import {
	type RefObject,
	useCallback,
	useEffectEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { prefersReducedMotion } from "@/lib/motion/spring";

const SCROLL_SETTLE_MS = 160;
const SCROLL_KEYS = new Set([
	"ArrowDown",
	"ArrowUp",
	"End",
	"Home",
	"PageDown",
	"PageUp",
]);

type ScrollMotion =
	| { kind: "seek"; index: number }
	| { kind: "manual"; origin: number }
	| { kind: "nudge" };

export function chapterSettleTarget({
	origin,
	top,
	maxTop,
	height,
	chapterStarts,
}: {
	origin: number;
	top: number;
	maxTop: number;
	height: number;
	chapterStarts: number[];
}) {
	const radius = Math.min(40, height * 0.06);
	if (top <= 0 || top >= maxTop - 1 || Math.abs(top - origin) < radius)
		return undefined;
	return chapterStarts.find((start) => {
		const offset = Math.abs(start - top);
		// A gesture that started near this edge can leave it without any pull.
		return (
			start <= maxTop &&
			offset >= 1 &&
			offset <= radius &&
			Math.abs(start - origin) > radius
		);
	});
}

function chapterAt(viewport: HTMLElement, index: number) {
	const chapter = viewport.children.item(index);
	return chapter instanceof HTMLElement && chapter.dataset.chapter
		? chapter
		: null;
}

function preserveChapterFocus(viewport: HTMLElement, index: number) {
	const focused = document.activeElement;
	if (
		focused !== viewport &&
		viewport.contains(focused) &&
		!chapterAt(viewport, index)?.contains(focused)
	)
		viewport.focus({ preventScroll: true });
}

function openingEase(value: number) {
	const progress = Math.max(0, Math.min(1, value));
	return progress * progress * (3 - 2 * progress);
}

type OpeningLayout = {
	start: number;
	end: number;
	handoff: number;
	width: number;
	diameter: number;
	initialY: number;
	alignAfter: number;
	alignRounding: number;
	sleeve: { x: number; y: number; size: number } | null;
	wipeDepth: number;
};

function measureOpeningArtwork(
	overlay: HTMLDivElement,
	viewport: HTMLElement,
	controlsInset: number,
): OpeningLayout | null {
	const opening = chapterAt(viewport, 0);
	const { clientWidth: width, clientHeight: height } = viewport;
	if (opening?.dataset.chapter !== "opening" || !height) return null;
	const following = chapterAt(viewport, 1);
	const overview = following?.dataset.chapter === "overview" ? following : null;
	const start = opening.offsetTop;
	const handoff = overview?.offsetTop ?? start + opening.offsetHeight;
	const end = overview ? handoff + overview.offsetHeight : handoff;
	const diameter = Math.max(
		height * 1.24,
		Math.min(width * 0.94, height * 1.34),
	);
	const distance = Math.max(1, handoff - start);
	const rounding = Math.min(height * 0.06, distance * 0.06);
	const normalY =
		start +
		Math.max(height * 0.1, Math.min(height, controlsInset) * 0.67) +
		diameter / 2;
	const slot = overview?.querySelector(".wrapped-overview-sleeve-slot");
	const pocket = slot?.getBoundingClientRect();
	const size = pocket ? Math.min(pocket.width, pocket.height) : 0;
	let sleeve: OpeningLayout["sleeve"] = null;
	let wipeDepth = 0;
	if (pocket && size > 0) {
		const scroller = viewport.getBoundingClientRect();
		// Store the slot in content coordinates. The native scroller carries both
		// the slot and the sleeve together, even between animation frames.
		sleeve = {
			x: pocket.left - scroller.left + pocket.width / 2,
			y: pocket.top - scroller.top + viewport.scrollTop + pocket.height / 2,
			size,
		};
		const stageTop =
			slot?.parentElement?.getBoundingClientRect().top ?? pocket.top;
		const contentTop = stageTop - scroller.top + viewport.scrollTop - handoff;
		wipeDepth = Math.min(height * 0.32, Math.max(0, contentTop - 8));
	}
	const initialY = sleeve
		? Math.min(
				sleeve.y,
				Math.max(normalY, sleeve.y - distance * 0.9 + rounding),
			)
		: normalY;
	const alignAfter = sleeve ? sleeve.y - initialY : 0;
	const alignRounding = Math.min(rounding, alignAfter / 2);
	const style = overlay.style;
	style.setProperty("--opening-artwork-span", `${end}px`);
	style.setProperty("--opening-disc-diameter", `${diameter}px`);
	style.setProperty("--opening-disc-track-start", `${start}px`);
	style.setProperty(
		"--opening-disc-track-size",
		`${(sleeve?.y ?? end) - start}px`,
	);
	style.setProperty("--opening-disc-inset", `${initialY - start}px`);
	style.setProperty("--opening-disc-anchor", sleeve ? "sticky" : "relative");
	style.setProperty("--opening-sleeve-size", `${sleeve?.size ?? 0}px`);
	style.setProperty("--opening-sleeve-x", `${sleeve?.x ?? 0}px`);
	style.setProperty("--opening-sleeve-y", `${sleeve?.y ?? 0}px`);
	style.setProperty("--opening-sleeve-display", sleeve ? "block" : "none");
	return {
		start,
		end,
		handoff,
		width,
		diameter,
		initialY,
		alignAfter,
		alignRounding,
		sleeve,
		wipeDepth,
	};
}

function syncOpeningArtwork(
	overlay: HTMLDivElement,
	layout: OpeningLayout,
	top: number,
) {
	const {
		start,
		end,
		handoff,
		width,
		diameter,
		initialY,
		alignAfter,
		alignRounding,
		sleeve,
	} = layout;
	if (top >= end) return;
	const initialX = width / 2;
	const travelled = Math.max(0, top - start);
	const distance = Math.max(1, handoff - start);
	const progress = travelled / distance;
	let discX = initialX;
	let discOffset = 0;
	let discScale = 1;
	let discOpacity = 1 - openingEase((progress - 0.73) / 0.25);
	// Without a handoff, the oversized disc stays inside the opening screen.
	let discClipBottom = `${initialY + diameter / 2 - handoff}px`;

	if (sleeve) {
		const { x: sleeveX, y: sleeveY, size: sleeveSize } = sleeve;
		const reduced = prefersReducedMotion();
		const tuckedX = sleeveX - sleeveSize * 0.12;
		const tuckedScale = (sleeveSize * 0.88) / diameter;

		if (!reduced) {
			// Shrink to the left of the sleeve, then slide into its pocket at a constant size.
			const approachDistance = Math.max(
				distance * 0.68,
				alignAfter + alignRounding,
			);
			const approach = openingEase(travelled / approachDistance);
			const insertion = openingEase(
				(travelled - approachDistance) / (distance - approachDistance),
			);
			const stagedX = Math.max(sleeveX - sleeveSize * 0.97, sleeveSize * 0.12);
			discX =
				initialX +
				(stagedX - initialX) * approach +
				(tuckedX - stagedX) * insertion;
			// Native sticky positioning holds the center, then carries it with
			// the sleeve. A small offset rounds that change in scroll velocity.
			const rounding = alignRounding - Math.abs(travelled - alignAfter);
			if (rounding > 0) discOffset = -(rounding ** 2) / (4 * alignRounding);
			discScale = 1 + (tuckedScale - 1) * approach;
			discOpacity = 1;
			discClipBottom = "-5rem";
		} else if (progress >= 1) {
			discX = tuckedX;
			discOffset = sleeveY - initialY;
			discScale = tuckedScale;
			discOpacity = 1;
			discClipBottom = "-5rem";
		}
	}

	const style = overlay.style;
	style.setProperty("--opening-disc-x", `${discX}px`);
	style.setProperty("--opening-disc-offset", `${discOffset}px`);
	style.setProperty("--opening-disc-scale", String(discScale));
	style.setProperty("--opening-disc-opacity", String(discOpacity));
	style.setProperty("--opening-disc-clip-bottom", discClipBottom);
}

export function useWrappedChapterScroll({
	viewport,
	controls,
	openingRecord,
	position,
	count,
	scrubbing,
	onChapterChange,
}: {
	viewport: RefObject<HTMLElement | null>;
	controls: RefObject<HTMLElement | null>;
	openingRecord?: RefObject<HTMLDivElement | null>;
	position: number;
	count: number;
	scrubbing: boolean;
	onChapterChange: (position: number) => void;
}) {
	const motion = useRef<ScrollMotion | null>(null);
	const controlsHeight = useRef(0);
	const openingLayout = useRef<OpeningLayout | null>(null);
	const [controlsPosition, setControlsPosition] = useState(position);
	const [scrolling, setScrolling] = useState(false);
	const syncControlsInset = useEffectEvent(
		(scroller: HTMLElement, header: HTMLElement) => {
			const inset = header.getBoundingClientRect().height;
			if (inset === controlsHeight.current) return;
			const pending =
				motion.current?.kind === "seek" ? motion.current.index : null;
			const screen = chapterAt(scroller, pending ?? position);
			const aligned =
				screen && Math.abs(scroller.scrollTop - screen.offsetTop) < 1;
			controlsHeight.current = inset;
			scroller.style.setProperty("--story-controls-height", `${inset}px`);
			if (screen && (pending !== null || aligned))
				scroller.scrollTo({
					top: screen.offsetTop,
					behavior: aligned || prefersReducedMotion() ? "instant" : "smooth",
				});
		},
	);
	const nudgeToChapter = useEffectEvent(
		(scroller: HTMLElement, origin: number) => {
			if (scrubbing || prefersReducedMotion()) return false;
			const height = scroller.clientHeight;
			const top = chapterSettleTarget({
				origin,
				top: scroller.scrollTop,
				maxTop: scroller.scrollHeight - height,
				height,
				chapterStarts: Array.from({ length: count }, (_, index) =>
					chapterAt(scroller, index),
				).flatMap((chapter) => (chapter ? [chapter.offsetTop] : [])),
			});
			if (top === undefined) return false;
			motion.current = { kind: "nudge" };
			scroller.scrollTo({ top, behavior: "smooth" });
			return true;
		},
	);

	const syncScroll = useEffectEvent(
		(scroller: HTMLElement, navigate: boolean) => {
			const height = scroller.clientHeight;
			if (height === 0) return;
			const top = scroller.scrollTop;
			const controlsInset = Math.min(controlsHeight.current, height);
			const controlsMidpoint = top + controlsInset / 2;
			const midpoint = controlsMidpoint + height / 2;
			const overlay = openingRecord?.current;
			const layout = openingLayout.current;
			let visible = position;
			let behindControls = controlsPosition;
			for (let index = 0; index < count; index++) {
				const screen = chapterAt(scroller, index);
				if (!screen) continue;
				const start = screen.offsetTop;
				const end = start + screen.offsetHeight;
				if (start <= midpoint && midpoint < end) visible = index;
				if (start <= controlsMidpoint && controlsMidpoint < end) {
					behindControls = index;
				}
			}
			if (layout && overlay) {
				syncOpeningArtwork(overlay, layout, top);
				const overview = chapterAt(scroller, 1);
				if (overview?.dataset.chapter === "overview") {
					const wipe =
						layout.wipeDepth *
						Math.min(1, Math.max(0, ((layout.handoff - top) / height) * 5));
					overview.style.setProperty("--chapter-wipe", `${wipe}px`);
					if (
						behindControls === 1 &&
						controlsMidpoint - layout.handoff < wipe * 0.64
					)
						behindControls = 0;
				}
			}
			if (behindControls !== controlsPosition)
				setControlsPosition(behindControls);
			if (
				!navigate ||
				scrubbing ||
				motion.current?.kind === "seek" ||
				motion.current?.kind === "nudge" ||
				visible === position
			)
				return;
			preserveChapterFocus(scroller, visible);
			onChapterChange(visible);
		},
	);

	useLayoutEffect(() => {
		const scroller = viewport.current;
		const header = controls.current;
		if (!scroller || !header) return;
		let frame = 0;
		let settle: ReturnType<typeof setTimeout> | undefined;
		let scrollingNow = false;
		let touching = false;
		const scheduleSettle = () => {
			clearTimeout(settle);
			if (touching) return;
			settle = setTimeout(() => {
				const previousMotion = motion.current;
				motion.current = null;
				syncScroll(scroller, true);
				if (
					previousMotion?.kind === "manual" &&
					nudgeToChapter(scroller, previousMotion.origin)
				) {
					scheduleSettle();
					return;
				}
				if (scrollingNow) {
					scrollingNow = false;
					setScrolling(false);
				}
			}, SCROLL_SETTLE_MS);
		};
		const onScroll = () => {
			if (!scrollingNow) {
				scrollingNow = true;
				setScrolling(true);
			}
			scheduleSettle();
			if (frame) return;
			frame = requestAnimationFrame(() => {
				frame = 0;
				syncScroll(scroller, true);
			});
		};
		const startManualScroll = (event: Event) => {
			const top = scroller.scrollTop;
			if (motion.current?.kind === "seek" || motion.current?.kind === "nudge")
				scroller.scrollTo({ top, behavior: "instant" });
			if (
				motion.current?.kind !== "manual" ||
				event.type === "pointerdown" ||
				event.type === "touchstart"
			)
				motion.current = { kind: "manual", origin: top };
			scheduleSettle();
		};
		function onScrollKey(event: KeyboardEvent) {
			if (!event.defaultPrevented && SCROLL_KEYS.has(event.key))
				startManualScroll(event);
		}
		function onTouchStart(event: TouchEvent) {
			touching = true;
			startManualScroll(event);
		}
		function onTouchEnd(event: TouchEvent) {
			if (!touching || event.touches.length) return;
			touching = false;
			scheduleSettle();
		}
		const syncLayout = () => {
			syncControlsInset(scroller, header);
			const overlay = openingRecord?.current;
			openingLayout.current = overlay
				? measureOpeningArtwork(overlay, scroller, controlsHeight.current)
				: null;
			syncScroll(scroller, false);
		};
		const observer = new ResizeObserver(syncLayout);
		observer.observe(scroller);
		observer.observe(header, { box: "border-box" });
		for (let index = 0; index < count; index++) {
			const chapter = chapterAt(scroller, index);
			if (chapter) observer.observe(chapter);
		}
		const sleeveSlot = scroller.querySelector(".wrapped-overview-sleeve-slot");
		if (sleeveSlot) observer.observe(sleeveSlot);
		if (sleeveSlot?.parentElement) observer.observe(sleeveSlot.parentElement);
		scroller.addEventListener("scroll", onScroll, { passive: true });
		scroller.addEventListener("keydown", onScrollKey);
		scroller.addEventListener("pointerdown", startManualScroll, {
			passive: true,
		});
		scroller.addEventListener("touchstart", onTouchStart, { passive: true });
		scroller.addEventListener("wheel", startManualScroll, { passive: true });
		const doc = scroller.ownerDocument;
		doc.addEventListener("touchend", onTouchEnd, { passive: true });
		doc.addEventListener("touchcancel", onTouchEnd, { passive: true });
		syncLayout();
		return () => {
			scroller.removeEventListener("scroll", onScroll);
			scroller.removeEventListener("keydown", onScrollKey);
			scroller.removeEventListener("pointerdown", startManualScroll);
			scroller.removeEventListener("touchstart", onTouchStart);
			scroller.removeEventListener("wheel", startManualScroll);
			doc.removeEventListener("touchend", onTouchEnd);
			doc.removeEventListener("touchcancel", onTouchEnd);
			observer.disconnect();
			cancelAnimationFrame(frame);
			clearTimeout(settle);
		};
	}, [controls, count, openingRecord, viewport]);

	const scrollToChapter = useCallback(
		(index: number, preview = false) => {
			const scroller = viewport.current;
			if (!scroller) return;
			const chapter = chapterAt(scroller, index);
			if (!chapter) return;
			if (!preview) preserveChapterFocus(scroller, index);
			if (
				motion.current?.kind === "seek" &&
				motion.current.index === index &&
				!prefersReducedMotion()
			)
				return;
			const aligned = Math.abs(scroller.scrollTop - chapter.offsetTop) < 1;
			const instant = aligned || prefersReducedMotion();
			motion.current = aligned ? null : { kind: "seek", index };
			scroller.scrollTo({
				top: chapter.offsetTop,
				behavior: instant ? "instant" : "smooth",
			});
			if (instant && openingRecord?.current && openingLayout.current)
				syncOpeningArtwork(
					openingRecord.current,
					openingLayout.current,
					scroller.scrollTop,
				);
		},
		[openingRecord, viewport],
	);

	return { scrollToChapter, scrolling, controlsPosition };
}
