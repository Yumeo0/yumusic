import {
	type RefObject,
	useCallback,
	useEffectEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { createSpring, prefersReducedMotion } from "@/lib/motion/spring";

const SCROLL_SETTLE_MS = 140;
const WHEEL_GAP_MS = 120;
const WHEEL_THRESHOLD = 24;
const CHAPTER_TRANSITION_RESPONSE = 0.44;
const OPENING_TRANSITION_RESPONSE = 0.66;
const SCROLL_KEYS = new Set([
	"ArrowDown",
	"ArrowUp",
	"End",
	"Home",
	"PageDown",
	"PageUp",
]);

type ChapterBounds = { index: number; start: number; end: number };
type ChapterTarget = {
	index: number;
	edge: "start" | "end";
	select: boolean;
};

type ChapterMotion = ChapterTarget & {
	top: number;
	fromTop: number;
	fromProgress: number;
	toProgress: number;
};

export function chapterSettleTarget(top: number, chapters: ChapterBounds[]) {
	let nearest: { index: number; top: number } | undefined;
	for (const { index, start, end } of chapters) {
		const aligned = Math.max(start, Math.min(end, top));
		if (nearest && Math.abs(nearest.top - top) <= Math.abs(aligned - top))
			continue;
		nearest = { index, top: aligned };
	}
	return nearest;
}

function chapterAt(viewport: HTMLElement, index: number) {
	const chapter = viewport.children.item(index);
	return chapter instanceof HTMLElement && chapter.dataset.chapter
		? chapter
		: null;
}

function chapterBounds(
	viewport: HTMLElement,
	index: number,
): ChapterBounds | null {
	const chapter = chapterAt(viewport, index);
	if (!chapter) return null;
	const height = viewport.clientHeight;
	const maxTop = viewport.scrollHeight - height;
	const start = Math.min(chapter.offsetTop, maxTop);
	const end = Math.min(
		Math.max(start, chapter.offsetTop + chapter.offsetHeight - height),
		maxTop,
	);
	return { index, start, end };
}

function chapterProgressAt(viewport: HTMLElement, count: number, top: number) {
	for (let index = 0; index < count - 1; index++) {
		const next = chapterAt(viewport, index + 1);
		if (!next || top >= next.offsetTop) continue;
		const bounds = chapterBounds(viewport, index);
		if (!bounds) return index;
		const distance = Math.max(1, next.offsetTop - bounds.end);
		return index + Math.max(0, (top - bounds.end) / distance);
	}
	return Math.max(0, count - 1);
}

function canScrollChild(
	event: Event,
	viewport: HTMLElement,
	direction: number,
) {
	for (
		let node = event.target instanceof Element ? event.target : null;
		node && node !== viewport;
		node = node.parentElement
	) {
		const limit = node.scrollHeight - node.clientHeight;
		if (
			limit <= 1 ||
			!/^(auto|scroll|overlay)$/.test(getComputedStyle(node).overflowY)
		)
			continue;
		if (direction < 0 ? node.scrollTop > 1 : node.scrollTop < limit - 1)
			return true;
	}
	return false;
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
	opening.style.setProperty("--opening-wipe-depth", `${wipeDepth}px`);
	if (wipeDepth === 0) opening.style.removeProperty("--opening-wipe");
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
	let discInSleeve = false;
	let discOpacity = 1 - openingEase((progress - 0.73) / 0.25);
	let discClipRight = "-5rem";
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
			if (insertion > 0) {
				const lip = sleeveX - sleeveSize / 2;
				const radius = (diameter * tuckedScale) / 2;
				// On narrow screens the disc can already overlap the cover when the slide starts.
				const cover = openingEase(insertion / 0.8);
				discInSleeve = stagedX + radius <= lip || cover === 1;
				if (!discInSleeve)
					discClipRight = `${(Math.max(0, discX + radius - lip) * cover) / discScale}px`;
			}
			discOpacity = 1;
			discClipBottom = "-5rem";
		} else if (progress >= 1) {
			discInSleeve = true;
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
	style.setProperty("--opening-disc-layer", discInSleeve ? "1" : "3");
	style.setProperty("--opening-disc-clip-right", discClipRight);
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
	readProgress,
	writeProgress,
}: {
	viewport: RefObject<HTMLElement | null>;
	controls: RefObject<HTMLElement | null>;
	openingRecord?: RefObject<HTMLDivElement | null>;
	position: number;
	count: number;
	scrubbing: boolean;
	onChapterChange: (position: number) => void;
	readProgress: () => number;
	writeProgress: (progress: number) => void;
}) {
	const seekChapter = useRef<
		((index: number, preview: boolean) => void) | null
	>(null);
	const controlsHeight = useRef(0);
	const openingLayout = useRef<OpeningLayout | null>(null);
	const [controlsPosition, setControlsPosition] = useState(position);
	const [transitionIndex, setTransitionIndex] = useState<number>();
	const readBar = useEffectEvent(readProgress);
	const writeBar = useEffectEvent(writeProgress);
	const scrollContext = useEffectEvent(() => ({ position, scrubbing }));
	const selectChapter = useEffectEvent(
		(scroller: HTMLElement, index: number) => {
			if (scrubbing || index === position) return;
			preserveChapterFocus(scroller, index);
			onChapterChange(index);
		},
	);

	const syncScroll = useEffectEvent((scroller: HTMLElement) => {
		const height = scroller.clientHeight;
		if (height === 0) return;
		const top = scroller.scrollTop;
		const controlsInset = Math.min(controlsHeight.current, height);
		const controlsMidpoint = top + controlsInset / 2;
		const overlay = openingRecord?.current;
		const layout = openingLayout.current;
		let behindControls = controlsPosition;
		for (let index = 0; index < count; index++) {
			const screen = chapterAt(scroller, index);
			if (!screen) continue;
			const start = screen.offsetTop;
			const end = start + screen.offsetHeight;
			if (start <= controlsMidpoint && controlsMidpoint < end) {
				behindControls = index;
				break;
			}
		}
		if (layout && overlay) {
			syncOpeningArtwork(overlay, layout, top);
			if (layout.wipeDepth > 0) {
				const wipe =
					layout.wipeDepth *
					Math.min(1, Math.max(0, ((layout.handoff - top) / height) * 5));
				chapterAt(scroller, 0)?.style.setProperty(
					"--opening-wipe",
					`${wipe}px`,
				);
				if (
					behindControls === 1 &&
					controlsMidpoint - layout.handoff < wipe * 0.64
				)
					behindControls = 0;
			}
		}
		if (behindControls !== controlsPosition)
			setControlsPosition(behindControls);
	});

	useLayoutEffect(() => {
		const scroller = viewport.current;
		const header = controls.current;
		if (!scroller || !header) return;
		let frame = 0;
		let settle: ReturnType<typeof setTimeout> | undefined;
		let motion: ChapterMotion | null = null;
		let nativeMotion: { origin: number; progress: number } | null = null;
		let touching = false;
		let lastWrittenTop: number | undefined;
		let lastTop = scroller.scrollTop;
		let lastLayout: ChapterBounds | null = null;
		let wheelTime = -Infinity;
		let wheelDirection = 0;
		let wheelTravel = 0;
		let wheelConsumed = false;

		const writeTop = (top: number) => {
			lastWrittenTop = top;
			scroller.scrollTo({ top, behavior: "instant" });
			lastTop = scroller.scrollTop;
			if (motion) {
				const distance = motion.top - motion.fromTop;
				const travelled = distance ? (lastTop - motion.fromTop) / distance : 1;
				const fraction = Math.max(0, Math.min(1, travelled));
				writeBar(
					motion.fromProgress +
						(motion.toProgress - motion.fromProgress) * fraction,
				);
			}
			syncScroll(scroller);
		};
		const spring = createSpring(scroller.scrollTop, writeTop, 1);
		const finish = () => {
			const reached = motion;
			motion = null;
			if (reached) {
				writeBar(reached.toProgress);
				lastLayout = chapterBounds(scroller, reached.index);
				if (reached.select) selectChapter(scroller, reached.index);
			}
			setTransitionIndex(undefined);
		};
		const animateTo = (destination: ChapterTarget, velocity?: number) => {
			const bounds = chapterBounds(scroller, destination.index);
			if (!bounds) return;
			const top = bounds[destination.edge];
			const toProgress = destination.index;
			if (
				motion?.index === destination.index &&
				motion.top === top &&
				motion.toProgress === toProgress
			) {
				motion.select = destination.select;
				return;
			}
			clearTimeout(settle);
			nativeMotion = null;
			const fromTop = scroller.scrollTop;
			const fromProgress = readBar();
			const nextMotion = {
				...destination,
				top,
				fromTop,
				fromProgress,
				toProgress,
			};
			if (Math.abs(fromTop - top) < 1) {
				motion = nextMotion;
				spring.jump(top);
				finish();
				return;
			}
			if (!motion) spring.jump(fromTop, velocity);
			motion = nextMotion;
			setTransitionIndex(destination.index);
			const openingHandoff =
				destination.index === 0 ||
				(destination.index === 1 &&
					chapterAt(scroller, 1)?.dataset.chapter === "overview" &&
					fromTop < bounds.start);
			spring.animate(top, {
				response: openingHandoff
					? OPENING_TRANSITION_RESPONSE
					: CHAPTER_TRANSITION_RESPONSE,
				onRest: finish,
			});
		};
		const captureNativeMotion = () => {
			nativeMotion ??= {
				origin: chapterProgressAt(scroller, count, lastTop),
				progress: readBar(),
			};
		};
		const syncNativeProgress = () => {
			if (!nativeMotion) return;
			lastTop = scroller.scrollTop;
			const position = chapterProgressAt(scroller, count, lastTop);
			const travelled = Math.min(1, Math.abs(position - nativeMotion.origin));
			writeBar(
				position +
					(nativeMotion.progress - nativeMotion.origin) * (1 - travelled),
			);
			setTransitionIndex(Math.round(position));
		};
		const settleNativeScroll = () => {
			clearTimeout(settle);
			if (!nativeMotion || touching || motion) return;
			syncNativeProgress();
			nativeMotion = null;
			const chapters: ChapterBounds[] = [];
			for (let index = 0; index < count; index++) {
				const bounds = chapterBounds(scroller, index);
				if (bounds) chapters.push(bounds);
			}
			const top = scroller.scrollTop;
			const target = chapterSettleTarget(top, chapters);
			if (target && Math.abs(target.top - top) >= 1) {
				animateTo({
					index: target.index,
					edge: target.top > top ? "start" : "end",
					select: true,
				});
				return;
			}
			if (target) {
				writeBar(target.index);
				lastLayout = chapterBounds(scroller, target.index);
				selectChapter(scroller, target.index);
			}
			setTransitionIndex(undefined);
		};
		const scheduleSettle = () => {
			clearTimeout(settle);
			if (!touching) settle = setTimeout(settleNativeScroll, SCROLL_SETTLE_MS);
		};
		const onScroll = () => {
			if (
				motion ||
				(lastWrittenTop !== undefined &&
					Math.abs(scroller.scrollTop - lastWrittenTop) < 1)
			)
				return;
			lastWrittenTop = undefined;
			captureNativeMotion();
			scheduleSettle();
			if (frame) return;
			frame = requestAnimationFrame(() => {
				frame = 0;
				syncNativeProgress();
				syncScroll(scroller);
			});
		};
		const moveWithinChapter = (index: number, delta: number) => {
			const bounds = chapterBounds(scroller, index);
			if (!bounds) return null;
			const top = motion?.top ?? scroller.scrollTop;
			const edge = delta > 0 ? bounds.end : bounds.start;
			if (Math.sign(delta) * (edge - top) < 1) return null;
			const next = Math.max(bounds.start, Math.min(bounds.end, top + delta));
			if (!motion) scroller.scrollTo({ top: next, behavior: "instant" });
			return Math.abs(edge - next) < 1 ? "edge" : "inside";
		};
		const onWheel = (event: WheelEvent) => {
			const { deltaMode, deltaX, deltaY } = event;
			const direction = Math.sign(deltaY);
			if (
				event.defaultPrevented ||
				event.ctrlKey ||
				Math.abs(deltaY) <= Math.abs(deltaX) ||
				canScrollChild(event, scroller, direction)
			)
				return;
			event.preventDefault();
			const { position: active, scrubbing } = scrollContext();
			if (scrubbing || touching) return;
			const now = performance.now();
			const interval = now - wheelTime;
			const newGesture =
				interval > WHEEL_GAP_MS || direction !== wheelDirection;
			wheelTime = now;
			wheelDirection = direction;
			if (newGesture) {
				wheelTravel = 0;
				wheelConsumed = false;
			}
			// A trackpad can keep emitting inertial events after a chapter is chosen.
			if (wheelConsumed) return;
			const height = scroller.clientHeight;
			const delta =
				deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? height : 1);
			const index = motion?.index ?? active;
			const within = moveWithinChapter(index, delta);
			if (within) {
				wheelConsumed = within === "edge";
				wheelTravel = 0;
				return;
			}
			wheelTravel += Math.abs(delta);
			if (wheelTravel < WHEEL_THRESHOLD) return;
			wheelConsumed = true;
			const velocity =
				direction *
				Math.min(
					height * 4,
					(Math.abs(delta) * 1000) / (newGesture ? 16 : Math.max(16, interval)),
				);
			animateTo(
				{
					index: index + direction,
					edge: direction > 0 ? "start" : "end",
					select: true,
				},
				velocity,
			);
		};
		const onScrollKey = (event: KeyboardEvent) => {
			const { key, target } = event;
			if (
				event.defaultPrevented ||
				event.isComposing ||
				event.altKey ||
				event.ctrlKey ||
				event.metaKey ||
				!SCROLL_KEYS.has(key) ||
				(target instanceof Element &&
					target.closest(
						'input, select, textarea, [contenteditable]:not([contenteditable="false"]), [role="slider"], [role="menu"]',
					))
			)
				return;
			const { position: active, scrubbing } = scrollContext();
			if (scrubbing || touching) return;
			const direction = key.endsWith("Up") || key === "Home" ? -1 : 1;
			if (canScrollChild(event, scroller, direction)) return;
			event.preventDefault();
			if (key === "Home" || key === "End") {
				animateTo({
					index: key === "Home" ? 0 : count - 1,
					edge: key === "Home" ? "start" : "end",
					select: true,
				});
				return;
			}
			const index = motion?.index ?? active;
			const distance = key.startsWith("Page")
				? scroller.clientHeight * 0.85
				: 40;
			if (!moveWithinChapter(index, direction * distance))
				animateTo({
					index: index + direction,
					edge: direction > 0 ? "start" : "end",
					select: true,
				});
		};
		function onTouchStart() {
			touching = true;
			clearTimeout(settle);
			if (!motion) return;
			spring.stop();
			motion = null;
			captureNativeMotion();
		}
		function onTouchEnd(event: TouchEvent) {
			if (!touching || event.touches.length) return;
			touching = false;
			if (nativeMotion) scheduleSettle();
		}
		const syncLayout = () => {
			const { position: active } = scrollContext();
			const top = scroller.scrollTop;
			const inset = header.getBoundingClientRect().height;
			if (inset !== controlsHeight.current) {
				controlsHeight.current = inset;
				scroller.style.setProperty("--story-controls-height", `${inset}px`);
			}
			const overlay = openingRecord?.current;
			openingLayout.current = overlay
				? measureOpeningArtwork(overlay, scroller, controlsHeight.current)
				: null;
			const bounds = chapterBounds(scroller, active);
			if (!lastLayout) writeBar(active);
			if (motion) animateTo(motion);
			else if (bounds && !touching && !nativeMotion) {
				if (
					!lastLayout ||
					(lastLayout.index === active && Math.abs(top - lastLayout.start) < 1)
				)
					writeTop(bounds.start);
				else if (
					lastLayout.index === active &&
					Math.abs(top - lastLayout.end) < 1
				)
					writeTop(bounds.end);
			}
			lastLayout = bounds;
			syncScroll(scroller);
		};
		seekChapter.current = (index, preview) => {
			if (!chapterAt(scroller, index)) return;
			if (!preview) preserveChapterFocus(scroller, index);
			animateTo({ index, edge: "start", select: false });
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
		scroller.addEventListener("scrollend", settleNativeScroll);
		scroller.addEventListener("keydown", onScrollKey);
		scroller.addEventListener("touchstart", onTouchStart, { passive: true });
		scroller.addEventListener("wheel", onWheel, { passive: false });
		const doc = scroller.ownerDocument;
		doc.addEventListener("touchend", onTouchEnd, { passive: true });
		doc.addEventListener("touchcancel", onTouchEnd, { passive: true });
		syncLayout();
		return () => {
			seekChapter.current = null;
			spring.stop();
			scroller.removeEventListener("scroll", onScroll);
			scroller.removeEventListener("scrollend", settleNativeScroll);
			scroller.removeEventListener("keydown", onScrollKey);
			scroller.removeEventListener("touchstart", onTouchStart);
			scroller.removeEventListener("wheel", onWheel);
			doc.removeEventListener("touchend", onTouchEnd);
			doc.removeEventListener("touchcancel", onTouchEnd);
			observer.disconnect();
			cancelAnimationFrame(frame);
			clearTimeout(settle);
		};
	}, [controls, count, openingRecord, viewport]);

	const scrollToChapter = useCallback((index: number, preview = false) => {
		seekChapter.current?.(index, preview);
	}, []);

	return { scrollToChapter, controlsPosition, transitionIndex };
}
