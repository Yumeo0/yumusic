import {
	type RefObject,
	useCallback,
	useEffectEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import {
	createSpring,
	GestureVelocity,
	prefersReducedMotion,
	projectMomentum,
} from "@/lib/motion/spring";
import { MOBILE_QUERY } from "@/lib/utils/viewport";

const SCROLL_SETTLE_MS = 140;
const WHEEL_GAP_MS = 120;
const WHEEL_THRESHOLD = 24;
export const WRAPPED_SWIPE_AXIS_THRESHOLD = 8;
const SWIPE_THRESHOLD = 28;
const CHAPTER_TRANSITION_RESPONSE = 0.44;
const OPENING_TRANSITION_RESPONSE = 0.66;
const TOUCH_RESPONSE_SCALE = 0.7;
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
	offset?: number;
	select: boolean;
	touch?: boolean;
};

type ChapterMotion = ChapterTarget & {
	top: number;
	fromTop: number;
	fromProgress: number;
	toProgress: number;
};

type SwipeRange = { start: number; end: number };

type ChapterDrag = {
	x: number;
	y: number;
	top: number;
	origin: number;
	travel: number;
	chapter: ChapterBounds;
	range: SwipeRange;
	velocity: GestureVelocity;
	started: boolean;
};

function clampTop(top: number, { start, end }: SwipeRange) {
	return Math.max(start, Math.min(end, top));
}

export function chapterSwipeRange(
	chapter: ChapterBounds,
	top: number,
	previous: ChapterBounds | null,
	next: ChapterBounds | null,
): SwipeRange {
	// Tall chapters consume a swipe up to their edge, like a wheel gesture.
	return {
		start:
			top <= chapter.start + 1
				? (previous?.end ?? chapter.start)
				: chapter.start,
		end: top >= chapter.end - 1 ? (next?.start ?? chapter.end) : chapter.end,
	};
}

export function chapterSwipeTarget(
	projected: number,
	origin: number,
	chapter: ChapterBounds,
	range: SwipeRange,
) {
	const top = clampTop(projected, range);
	// Grabbing a spring between pages should still require new travel to reverse it.
	if (top <= Math.min(chapter.start, origin) - SWIPE_THRESHOLD)
		return { index: chapter.index - 1, top: range.start };
	if (top >= Math.max(chapter.end, origin) + SWIPE_THRESHOLD)
		return { index: chapter.index + 1, top: range.end };
	return { index: chapter.index, top: clampTop(top, chapter) };
}

export function chapterSettleTarget(top: number, chapters: ChapterBounds[]) {
	let nearest: { index: number; top: number } | undefined;
	for (const chapter of chapters) {
		const aligned = clampTop(top, chapter);
		if (nearest && Math.abs(nearest.top - top) <= Math.abs(aligned - top))
			continue;
		nearest = { index: chapter.index, top: aligned };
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

function measureChapterWipes(viewport: HTMLElement, count: number) {
	const limit = viewport.clientHeight * 0.32;
	const depths = Array.from({ length: count }, (_, index) => {
		const next = chapterAt(viewport, index + 1);
		if (!next) return 0;
		const content =
			next.querySelector(".wrapped-stage-grid") ??
			next.querySelector(
				".wrapped-song-cover-grid, .wrapped-story-frame, .wrapped-summary-display",
			);
		if (!content) return 0;
		const clearance =
			content.getBoundingClientRect().top - next.getBoundingClientRect().top;
		// Leave room for the first content on the incoming page.
		return Math.min(limit, Math.max(0, clearance - 8));
	});
	depths.forEach((depth, index) => {
		chapterAt(viewport, index)?.style.setProperty(
			"--chapter-wipe-depth",
			`${depth}px`,
		);
	});
	return depths;
}

type OpeningLayout = {
	start: number;
	end: number;
	handoff: number;
	width: number;
	compact: boolean;
	diameter: number;
	initialY: number;
	alignAfter: number;
	alignRounding: number;
	sleeve: { x: number; y: number; size: number } | null;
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
	if (pocket && size > 0) {
		const scroller = viewport.getBoundingClientRect();
		// Store the slot in content coordinates. The native scroller carries both
		// the slot and the sleeve together, even between animation frames.
		sleeve = {
			x: pocket.left - scroller.left + pocket.width / 2,
			y: pocket.top - scroller.top + viewport.scrollTop + pocket.height / 2,
			size,
		};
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
		compact: window.matchMedia(MOBILE_QUERY).matches,
		diameter,
		initialY,
		alignAfter,
		alignRounding,
		sleeve,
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
		compact,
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
	let sleeveOffset = 0;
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
			const lip = sleeveX - sleeveSize / 2;
			const radius = (diameter * tuckedScale) / 2;
			let stagedX = Math.max(sleeveX - sleeveSize * 0.97, sleeveSize * 0.12);
			if (compact) {
				// Make room at the sleeve's lip before the disc moves behind it.
				const gap = 8;
				const shift = Math.min(
					sleeveSize / 4,
					Math.max(0, width - sleeveX - sleeveSize / 2 - gap),
					Math.max(0, stagedX + radius + gap - lip),
				);
				stagedX = Math.min(stagedX, lip + shift - radius - gap);
				const sleeveApproach = openingEase(
					travelled / (approachDistance * 0.8),
				);
				sleeveOffset = shift * (sleeveApproach - insertion);
				discInSleeve = travelled >= approachDistance;
			}
			discX =
				initialX +
				(stagedX - initialX) * approach +
				(tuckedX - stagedX) * insertion;
			// Native sticky positioning holds the center, then carries it with
			// the sleeve. A small offset rounds that change in scroll velocity.
			const rounding = alignRounding - Math.abs(travelled - alignAfter);
			if (rounding > 0) discOffset = -(rounding ** 2) / (4 * alignRounding);
			discScale = 1 + (tuckedScale - 1) * approach;
			if (!compact && insertion > 0) {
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
	style.setProperty("--opening-sleeve-offset", `${sleeveOffset}px`);
}

export function useWrappedChapterScroll({
	viewport,
	controls,
	openingRecord,
	position,
	count,
	ready,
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
	ready: boolean;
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
	const chapterWipeDepths = useRef<number[]>([]);
	const wipingChapter = useRef<HTMLElement | null>(null);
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
		let outgoing: HTMLElement | null = null;
		let wipe = 0;
		for (let index = 0; index < count; index++) {
			const screen = chapterAt(scroller, index);
			if (!screen) continue;
			const start = screen.offsetTop;
			const end = start + screen.offsetHeight;
			const depth = chapterWipeDepths.current[index];
			if (
				depth > 0 &&
				start <= top &&
				top < end &&
				top + height > end &&
				!prefersReducedMotion()
			) {
				outgoing = screen;
				wipe = depth * Math.min(1, ((end - top) / height) * 5);
				if (controlsMidpoint < end + wipe * 0.64) {
					behindControls = index;
					break;
				}
			}
			if (start <= controlsMidpoint && controlsMidpoint < end) {
				behindControls = index;
				break;
			}
		}
		if (wipingChapter.current !== outgoing) {
			wipingChapter.current?.removeAttribute("data-wiping");
			wipingChapter.current?.style.removeProperty("--chapter-wipe");
			outgoing?.setAttribute("data-wiping", "");
			wipingChapter.current = outgoing;
		}
		outgoing?.style.setProperty("--chapter-wipe", `${wipe}px`);
		if (layout && overlay) syncOpeningArtwork(overlay, layout, top);
		if (behindControls !== controlsPosition)
			setControlsPosition(behindControls);
	});

	useLayoutEffect(() => {
		if (!ready) return;
		const scroller = viewport.current;
		const header = controls.current;
		if (!scroller || !header) return;
		let frame = 0;
		let settle: ReturnType<typeof setTimeout> | undefined;
		let motion: ChapterMotion | null = null;
		let nativeMotion: { origin: number; progress: number } | null = null;
		let touching = false;
		let touchDrag: ChapterDrag | null = null;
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
			const top = clampTop(
				bounds[destination.edge] + (destination.offset ?? 0),
				bounds,
			);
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
			const response = openingHandoff
				? OPENING_TRANSITION_RESPONSE
				: CHAPTER_TRANSITION_RESPONSE;
			spring.animate(top, {
				response: destination.touch
					? response * TOUCH_RESPONSE_SCALE
					: response,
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
		const onTouchStart = (event: TouchEvent) => {
			touching = true;
			clearTimeout(settle);
			touchDrag = null;
			if (
				event.touches.length !== 1 ||
				scrollContext().scrubbing ||
				(event.target instanceof Element &&
					event.target.closest("[data-wrapped-reveal-handle]"))
			)
				return;
			const touch = event.touches[0];
			const top = scroller.scrollTop;
			// A new swipe advances from the page the previous gesture chose.
			const index =
				motion?.index ?? Math.round(chapterProgressAt(scroller, count, top));
			const origin = motion?.top ?? top;
			const chapter = chapterBounds(scroller, index);
			if (!chapter) return;
			const velocity = new GestureVelocity();
			velocity.add(0);
			touchDrag = {
				x: touch.clientX,
				y: touch.clientY,
				top,
				origin,
				travel: 0,
				chapter,
				range: chapterSwipeRange(
					chapter,
					origin,
					chapterBounds(scroller, index - 1),
					chapterBounds(scroller, index + 1),
				),
				velocity,
				started: false,
			};
		};
		const onTouchMove = (event: TouchEvent) => {
			const drag = touchDrag;
			if (!drag) return;
			if (
				event.touches.length !== 1 ||
				!event.cancelable ||
				event.defaultPrevented
			) {
				touchDrag = null;
				return;
			}
			const touch = event.touches[0];
			const travel = drag.y - touch.clientY;
			if (!drag.started) {
				if (
					Math.abs(touch.clientX - drag.x) >
					Math.max(WRAPPED_SWIPE_AXIS_THRESHOLD, Math.abs(travel))
				) {
					touchDrag = null;
					return;
				}
				if (Math.abs(travel) < WRAPPED_SWIPE_AXIS_THRESHOLD) return;
				if (canScrollChild(event, scroller, Math.sign(travel))) {
					touchDrag = null;
					return;
				}
				drag.started = true;
				if (motion) {
					spring.stop();
					motion = null;
				}
				drag.top = scroller.scrollTop;
				captureNativeMotion();
			}
			event.preventDefault();
			// Keep following the finger from the presented position, even while
			// the previous swipe's destination is still ahead of it.
			const top = clampTop(drag.top + travel, {
				start: Math.min(drag.top, drag.range.start),
				end: Math.max(drag.top, drag.range.end),
			});
			drag.travel = travel;
			drag.velocity.add(travel);
			writeTop(top);
			syncNativeProgress();
		};
		const onTouchEnd = (event: TouchEvent) => {
			if (!touching || event.touches.length) return;
			touching = false;
			const drag = touchDrag;
			touchDrag = null;
			if (!drag?.started) {
				if (nativeMotion) scheduleSettle();
				return;
			}
			const top = scroller.scrollTop;
			const cancelled = event.type === "touchcancel";
			const velocity = cancelled ? 0 : drag.velocity.read();
			const travel = cancelled
				? 0
				: drag.travel + projectMomentum(velocity, 0.99);
			const target = chapterSwipeTarget(
				drag.origin + travel,
				drag.origin,
				drag.chapter,
				drag.range,
			);
			const remaining = target.top - top;
			const direction = Math.sign(remaining);
			animateTo(
				{
					index: target.index,
					edge: target.index < drag.chapter.index ? "end" : "start",
					offset:
						target.index === drag.chapter.index
							? target.top - drag.chapter.start
							: undefined,
					select: true,
					touch: true,
				},
				direction *
					Math.max(0, Math.min(direction * velocity, Math.abs(remaining) * 8)),
			);
		};
		const chapterContents = scroller.querySelectorAll<HTMLElement>(
			".wrapped-chapter-content",
		);
		const fitChapterContent = () => {
			if (!scroller.parentElement?.hasAttribute("data-compact")) return;
			// Measure the natural height before scaling so text and controls stay in view.
			const scales = Array.from(chapterContents, (content) => {
				const available = content.parentElement?.clientHeight ?? 0;
				const height = content.offsetHeight;
				return height > available ? String(available / height) : "";
			});
			chapterContents.forEach((content, index) => {
				content.style.setProperty("--story-content-scale", scales[index]);
			});
		};
		const syncLayout = () => {
			const { position: active } = scrollContext();
			const top = scroller.scrollTop;
			const inset = header.getBoundingClientRect().height;
			if (inset !== controlsHeight.current) {
				controlsHeight.current = inset;
				scroller.style.setProperty("--story-controls-height", `${inset}px`);
			}
			fitChapterContent();
			chapterWipeDepths.current = measureChapterWipes(scroller, count);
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
		for (const content of chapterContents) {
			if (content.parentElement) observer.observe(content.parentElement);
			observer.observe(content);
		}
		const sleeveSlot = scroller.querySelector(".wrapped-overview-sleeve-slot");
		if (sleeveSlot) observer.observe(sleeveSlot);
		if (sleeveSlot?.parentElement) observer.observe(sleeveSlot.parentElement);
		scroller.addEventListener("scroll", onScroll, { passive: true });
		scroller.addEventListener("scrollend", settleNativeScroll);
		scroller.addEventListener("keydown", onScrollKey);
		scroller.addEventListener("touchstart", onTouchStart, { passive: true });
		scroller.addEventListener("touchmove", onTouchMove, { passive: false });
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
			scroller.removeEventListener("touchmove", onTouchMove);
			scroller.removeEventListener("wheel", onWheel);
			doc.removeEventListener("touchend", onTouchEnd);
			doc.removeEventListener("touchcancel", onTouchEnd);
			observer.disconnect();
			cancelAnimationFrame(frame);
			clearTimeout(settle);
		};
	}, [controls, count, openingRecord, ready, viewport]);

	const scrollToChapter = useCallback((index: number, preview = false) => {
		seekChapter.current?.(index, preview);
	}, []);

	return { scrollToChapter, controlsPosition, transitionIndex };
}
